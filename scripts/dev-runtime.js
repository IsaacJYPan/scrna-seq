#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');

const DEFAULT_WORKER_DRAIN_MS = 630000;
const DEFAULT_CHILD_STOP_MS = 15000;
// The production worker deliberately keeps its 1 GiB admission default in
// workerRuntime.js. The all-in-one local supervisor needs a smaller fallback so
// contributors can exercise the durable workflow on constrained workstations.
// An explicit environment value always wins.
const DEFAULT_DEV_WORKER_MIN_FREE_MEMORY_MB = 256;

function positiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      child.off('exit', onExit);
    };
    const onExit = () => { cleanup(); resolve(); };
    child.once('exit', onExit);
    timer = setTimeout(() => {
      cleanup();
      reject(Object.assign(new Error('Child did not stop before its deadline.'), { code: 'CHILD_STOP_TIMEOUT' }));
    }, timeoutMs);
  });
}

function requestIpcShutdown(child) {
  if (!child || !child.connected || typeof child.send !== 'function') return false;
  try {
    child.send({ type: 'cairn:shutdown' }, () => {});
    return true;
  } catch {
    return false;
  }
}

const DEV_WORKER_STARTUP_TIMEOUT_MS = String(15 * 60 * 1000);

async function stopChild(record, options = {}) {
  if (!record || !record.child || record.child.exitCode !== null || record.child.signalCode !== null) return;
  const child = record.child;
  const graceful = options.graceful === true;
  if (!graceful || !requestIpcShutdown(child)) child.kill('SIGTERM');
  try {
    await waitForExit(child, options.timeoutMs || DEFAULT_CHILD_STOP_MS);
  } catch {
    child.kill('SIGKILL');
    await waitForExit(child, 5000).catch(() => {});
    throw Object.assign(new Error(`${record.label} required forced termination.`), { code: 'CHILD_STOP_TIMEOUT' });
  }
}

function createDevRuntime(options = {}) {
  const root = options.root || path.resolve(__dirname, '..');
  const env = options.env || process.env;
  const spawnFn = options.spawn || spawn;
  const logger = options.logger || console;
  const exit = options.exit || ((code) => process.exit(code));
  // The desktop app's built-in mode serves the built pages from the web
  // service, sends each process's output to a log file and runs the children
  // on Electron's Node.
  const withVite = options.vite !== false;
  const execPath = options.execPath || process.execPath;
  const stdioFor = options.stdio || ((_label, ipc) => (ipc ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit'));
  const explicitExternalR = env.R_RUNTIME_MODE === 'external'
    || (env.R_BACKEND_URL && env.R_RUNTIME_MODE !== 'owned');
  const sharedToken = env.R_API_TOKEN
    || (explicitExternalR ? '' : crypto.randomBytes(32).toString('hex'));
  const plumberPort = env.PLUMBER_PORT || '8000';
  const rBaseUrl = env.R_BACKEND_URL || `http://127.0.0.1:${plumberPort}`;
  // Agent sandboxes and Expert R run in a fresh no-network container per run.
  // Setting EXPERT_R_SANDBOX_IMAGE (an image pinned by sha256) starts the
  // sandbox broker beside the stack and points the web service and worker at it.
  const sandboxImage = String(env.EXPERT_R_SANDBOX_IMAGE || '').trim();
  const sandbox = sandboxImage ? {
    image: sandboxImage,
    token: /^[0-9a-f]{64}$/.test(String(env.EXPERT_R_SANDBOX_TOKEN || '')) ? env.EXPERT_R_SANDBOX_TOKEN : crypto.randomBytes(32).toString('hex'),
    port: String(positiveInt(env.EXPERT_R_SANDBOX_PORT, 8090)),
    workRoot: env.EXPERT_R_SANDBOX_WORK_ROOT || path.join(root, '.expert-r-work'),
  } : null;
  const sandboxEnv = sandbox ? {
    APP_DEPLOYMENT_MODE: env.APP_DEPLOYMENT_MODE || 'private',
    EXPERT_R_ENABLED: 'true',
    // On one researcher's machine, project writers may use the sandbox without a
    // separate operator approval. A deployment sets its own policy.
    EXPERT_R_ACCESS_POLICY: env.EXPERT_R_ACCESS_POLICY || 'project-roles',
    EXPERT_R_SANDBOX_URL: `http://127.0.0.1:${sandbox.port}`,
    EXPERT_R_SANDBOX_TOKEN: sandbox.token,
  } : {};
  // Without the image, custom R can still run on a connected Linux computer
  // (compute runners confine it there), so it stays on unless turned off.
  const runnersOn = String(env.CAIRN_COMPUTE_MODE || 'hybrid').trim().toLowerCase() !== 'server';
  const runnerOnlyEnv = !sandbox && runnersOn && env.EXPERT_R_ENABLED !== 'false' ? {
    APP_DEPLOYMENT_MODE: env.APP_DEPLOYMENT_MODE || 'private',
    EXPERT_R_ENABLED: 'true',
    EXPERT_R_ACCESS_POLICY: env.EXPERT_R_ACCESS_POLICY || 'project-roles',
  } : {};
  const common = { ...env, R_API_TOKEN: sharedToken, ...sandboxEnv, ...runnerOnlyEnv };
  const configuredWorkerMinFreeMemoryMb = env.JOB_WORKER_MIN_FREE_MEMORY_MB;
  const devWorkerMinFreeMemoryMb = configuredWorkerMinFreeMemoryMb === undefined
    || configuredWorkerMinFreeMemoryMb === null
    || String(configuredWorkerMinFreeMemoryMb).trim() === ''
    ? String(DEFAULT_DEV_WORKER_MIN_FREE_MEMORY_MB)
    : String(configuredWorkerMinFreeMemoryMb).trim();
  // Set R_COMPUTE_RUNTIME_MODE=shared to run one worker on one R, which needs
  // less memory but lets a long analysis hold up everything else.
  const separateComputeLane = String(env.R_COMPUTE_RUNTIME_MODE || '').trim().toLowerCase() !== 'shared';
  const children = new Map();
  let stopping = false;
  let stopPromise = null;

  function launch(label, script, args, childEnv, ipc = false) {
    const child = spawnFn(execPath, [script, ...args], {
      cwd: root,
      env: childEnv,
      stdio: stdioFor(label, ipc),
      windowsHide: true,
    });
    const record = { label, child };
    children.set(label, record);
    child.on('error', () => { void stop(1, `${label} could not start`); });
    child.on('exit', (code, signal) => {
      if (!stopping) void stop(code === 0 && !signal ? 0 : 1, `${label} exited`);
    });
    return record;
  }

  function start() {
    if (!sharedToken) {
      throw Object.assign(new Error('R_API_TOKEN is required when using an external R runtime.'), {
        code: 'R_API_TOKEN_REQUIRED',
      });
    }
    if (sandbox) {
      launch('sandbox', path.join(root, 'backend', 'expertSandboxBroker.js'), [], {
        ...common,
        EXPERT_R_SANDBOX_IMAGE: sandbox.image,
        EXPERT_R_SANDBOX_HOST: '127.0.0.1',
        EXPERT_R_SANDBOX_PORT: sandbox.port,
        EXPERT_R_SANDBOX_WORK_ROOT: sandbox.workRoot,
      }, true);
    }
    const viteScript = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
    if (withVite) launch('vite', viteScript, [], common, false);
    launch('web', path.join(root, 'server.js'), [], {
      ...common,
      ENABLE_JOB_WORKER: 'false',
      R_RUNTIME_MODE: explicitExternalR ? 'external' : 'owned',
      R_BACKEND_URL: explicitExternalR ? rBaseUrl : '',
    }, true);
    const workerEnv = {
      ...common,
      ENABLE_JOB_WORKER: 'true',
      R_RUNTIME_MODE: 'external',
      R_BACKEND_URL: rBaseUrl,
      JOB_WORKER_MIN_FREE_MEMORY_MB: devWorkerMinFreeMemoryMb,
      // R loading Seurat can take minutes on a busy or cold machine. Wait for
      // it here instead of exiting, which would take the whole app down.
      JOB_WORKER_STARTUP_TIMEOUT_MS: env.JOB_WORKER_STARTUP_TIMEOUT_MS ?? DEV_WORKER_STARTUP_TIMEOUT_MS,
    };
    if (!separateComputeLane) {
      launch('worker', path.join(root, 'worker.js'), [], { ...workerEnv, R_COMPUTE_RUNTIME_MODE: 'shared' }, true);
      return api;
    }
    // Two lanes, as in the production topology. The interactive lane opens,
    // forks and saves results on the browser's R; the compute lane runs
    // pipelines and analyses on an R of its own, so a long marker run never
    // delays opening a result or the browser's own R calls.
    const lane = { JOB_WORKER_POOL_SIZE: '2', JOB_WORKER_ALLOWED_JOB_TYPES: '' };
    launch('worker', path.join(root, 'worker.js'), [], {
      ...workerEnv, ...lane, JOB_WORKER_LANE: 'interactive', JOB_WORKER_POOL_SLOT: '1', R_COMPUTE_RUNTIME_MODE: 'shared',
    }, true);
    launch('worker-compute', path.join(root, 'worker.js'), [], {
      ...workerEnv, ...lane, JOB_WORKER_LANE: 'compute', JOB_WORKER_POOL_SLOT: '2',
      JOB_WORKER_HEALTH_PORT: String(positiveInt(env.JOB_WORKER_HEALTH_PORT, 3101) + 1),
      R_COMPUTE_RUNTIME_MODE: env.R_COMPUTE_BACKEND_URL ? '' : 'owned',
    }, true);
    return api;
  }

  function stop(code = 0, reason = '') {
    if (stopPromise) return stopPromise;
    stopping = true;
    stopPromise = (async () => {
      if (reason && typeof logger.log === 'function') {
        logger.log(`[dev] ${reason}; draining the split stack.`);
      }
      let exitCode = code;
      const workerDrainMs = positiveInt(env.JOB_WORKER_DRAIN_TIMEOUT_MS, DEFAULT_WORKER_DRAIN_MS) + 10000;
      const drains = ['worker', 'worker-compute'].map((label) => stopChild(children.get(label), { graceful: true, timeoutMs: workerDrainMs }));
      for (const outcome of await Promise.allSettled(drains)) if (outcome.status === 'rejected') exitCode = 1;
      // The web process owns local R, so it must remain alive until the worker's
      // current R request has drained. Only then stop web/R and finally Vite.
      try { await stopChild(children.get('web'), { graceful: true, timeoutMs: DEFAULT_CHILD_STOP_MS }); }
      catch { exitCode = 1; }
      try { await stopChild(children.get('vite'), { graceful: false, timeoutMs: DEFAULT_CHILD_STOP_MS }); }
      catch { exitCode = 1; }
      try { await stopChild(children.get('sandbox'), { graceful: true, timeoutMs: DEFAULT_CHILD_STOP_MS }); }
      catch { exitCode = 1; }
      exit(exitCode);
      return exitCode;
    })();
    return stopPromise;
  }

  function forceStop(code = 1) {
    stopping = true;
    for (const { child } of children.values()) {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch { /* best effort */ }
      }
    }
    exit(code);
  }

  const api = Object.freeze({ start, stop, forceStop, children });
  return api;
}

function main() {
  const runtime = createDevRuntime();
  try {
    runtime.start();
  } catch (error) {
    const code = error && error.code ? error.code : 'DEV_RUNTIME_START_FAILED';
    console.error(`[dev] refusing to start (${code}).`);
    process.exit(1);
  }
  let signalCount = 0;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      signalCount += 1;
      if (signalCount > 1) runtime.forceStop(1);
      else void runtime.stop(0, signal);
    });
  }
}

if (require.main === module) main();

module.exports = {
  DEFAULT_WORKER_DRAIN_MS,
  DEFAULT_DEV_WORKER_MIN_FREE_MEMORY_MB,
  waitForExit,
  stopChild,
  createDevRuntime,
  main,
};
