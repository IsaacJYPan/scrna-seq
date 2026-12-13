import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';

const {
  DEFAULT_DEV_WORKER_MIN_FREE_MEMORY_MB,
  createDevRuntime,
} = require('./dev-runtime');
const { parseStandaloneWorkerConfig } = require('../backend/workerRuntime');

function fakeChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.connected = true;
  child.send = (_message, callback) => {
    queueMicrotask(() => {
      child.exitCode = 0;
      child.emit('exit', 0, null);
      if (typeof callback === 'function') callback();
    });
    return true;
  };
  child.kill = (signal) => {
    queueMicrotask(() => {
      child.signalCode = signal;
      child.emit('exit', null, signal);
    });
    return true;
  };
  return child;
}

function startRuntime(env = {}) {
  const launches = [];
  const runtime = createDevRuntime({
    env: {
      R_RUNTIME_MODE: 'external',
      R_BACKEND_URL: 'http://127.0.0.1:8000',
      R_API_TOKEN: 'x'.repeat(32),
      ...env,
    },
    spawn: (command, args, options) => {
      launches.push({ command, args, options });
      return fakeChild();
    },
    exit: () => {},
  });
  runtime.start();
  return { runtime, launches };
}

describe('local development runtime memory admission', () => {
  it('does not change the standalone worker production default', () => {
    const config = parseStandaloneWorkerConfig({ ENABLE_JOB_WORKER: 'true' }, {
      logger: { info() {}, warn() {}, error() {} },
    });

    expect(config.minFreeMemoryMb).toBe(1024);
  });

  it('uses a constrained-workstation fallback only for its spawned worker', async () => {
    const { runtime, launches } = startRuntime();
    const worker = launches.find(({ args }) => args[0].endsWith('worker.js'));
    const web = launches.find(({ args }) => args[0].endsWith('server.js'));

    expect(DEFAULT_DEV_WORKER_MIN_FREE_MEMORY_MB).toBe(256);
    expect(worker.options.env.JOB_WORKER_MIN_FREE_MEMORY_MB).toBe('256');
    expect(web.options.env.JOB_WORKER_MIN_FREE_MEMORY_MB).toBeUndefined();

    await runtime.stop();
  });

  it('preserves an explicit worker admission threshold', async () => {
    const { runtime, launches } = startRuntime({ JOB_WORKER_MIN_FREE_MEMORY_MB: '768' });
    const worker = launches.find(({ args }) => args[0].endsWith('worker.js'));

    expect(worker.options.env.JOB_WORKER_MIN_FREE_MEMORY_MB).toBe('768');

    await runtime.stop();
  });

  it('does not replace an explicit invalid setting with the development fallback', async () => {
    const { runtime, launches } = startRuntime({ JOB_WORKER_MIN_FREE_MEMORY_MB: 0 });
    const worker = launches.find(({ args }) => args[0].endsWith('worker.js'));

    expect(worker.options.env.JOB_WORKER_MIN_FREE_MEMORY_MB).toBe('0');

    await runtime.stop();
  });
});

describe('local development sandbox broker', () => {
  it('starts no broker unless a sandbox image is configured', () => {
    const { launches } = startRuntime();
    expect(launches.some((l) => String(l.args[0]).includes('expertSandboxBroker'))).toBe(false);
    // Custom R stays on for connected computers, with no server sandbox URL.
    const web = launches.find((l) => String(l.args[0]).includes('server.js')).options.env;
    expect(web).toMatchObject({ EXPERT_R_ENABLED: 'true', APP_DEPLOYMENT_MODE: 'private' });
    expect(web.EXPERT_R_SANDBOX_URL).toBeUndefined();
    const serverOnly = startRuntime({ CAIRN_COMPUTE_MODE: 'server' }).launches;
    expect(serverOnly.find((l) => String(l.args[0]).includes('server.js')).options.env.EXPERT_R_ENABLED).toBeUndefined();
    const off = startRuntime({ EXPERT_R_ENABLED: 'false' }).launches;
    expect(off.find((l) => String(l.args[0]).includes('server.js')).options.env.EXPERT_R_ENABLED).toBe('false');
  });

  it('starts the broker with the pinned image and points web and worker at it with one token', () => {
    const image = `cairn-r@sha256:${'a'.repeat(64)}`;
    const { launches } = startRuntime({ EXPERT_R_SANDBOX_IMAGE: image });
    const broker = launches.find((l) => String(l.args[0]).includes('expertSandboxBroker'));
    const web = launches.find((l) => String(l.args[0]).includes('server.js'));
    const worker = launches.find((l) => String(l.args[0]).includes('worker.js'));
    expect(broker.options.env).toMatchObject({ EXPERT_R_SANDBOX_IMAGE: image, EXPERT_R_SANDBOX_HOST: '127.0.0.1', EXPERT_R_SANDBOX_PORT: '8090' });
    const token = broker.options.env.EXPERT_R_SANDBOX_TOKEN;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    for (const child of [web, worker]) {
      expect(child.options.env).toMatchObject({ EXPERT_R_ENABLED: 'true', EXPERT_R_SANDBOX_URL: 'http://127.0.0.1:8090',
        EXPERT_R_SANDBOX_TOKEN: token, APP_DEPLOYMENT_MODE: 'private', EXPERT_R_ACCESS_POLICY: 'project-roles' });
    }
  });
});

describe('local development background-job R', () => {
  const workers = (env) => startRuntime(env).launches.filter((l) => l.args[0].endsWith('worker.js')).map((l) => l.options.env);

  it('runs an interactive lane on the browser R and a compute lane on its own R', () => {
    const [interactive, compute] = workers({});
    expect(interactive).toMatchObject({ JOB_WORKER_LANE: 'interactive', JOB_WORKER_POOL_SLOT: '1', JOB_WORKER_POOL_SIZE: '2', R_COMPUTE_RUNTIME_MODE: 'shared' });
    expect(compute).toMatchObject({ JOB_WORKER_LANE: 'compute', JOB_WORKER_POOL_SLOT: '2', JOB_WORKER_POOL_SIZE: '2', R_COMPUTE_RUNTIME_MODE: 'owned', JOB_WORKER_HEALTH_PORT: '3102' });
    expect(compute.R_BACKEND_URL).toBe(interactive.R_BACKEND_URL);
  });

  it('waits minutes for a slow R to start instead of quitting the app', () => {
    for (const w of workers({})) expect(w.JOB_WORKER_STARTUP_TIMEOUT_MS).toBe('900000');
    for (const w of workers({ JOB_WORKER_STARTUP_TIMEOUT_MS: '45000' })) expect(w.JOB_WORKER_STARTUP_TIMEOUT_MS).toBe('45000');
  });

  it('keeps one worker on one R when asked to share', () => {
    const shared = workers({ R_COMPUTE_RUNTIME_MODE: 'shared' });
    expect(shared).toHaveLength(1);
    expect(shared[0].JOB_WORKER_LANE).toBeUndefined();
    expect(shared[0].R_COMPUTE_RUNTIME_MODE).toBe('shared');
  });

  it('uses a configured external job R instead of starting one', () => {
    expect(workers({ R_COMPUTE_BACKEND_URL: 'http://127.0.0.1:9100' })[1].R_COMPUTE_RUNTIME_MODE).toBe('');
  });
});
