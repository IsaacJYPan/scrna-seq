'use strict';

// Supervises the R process a worker slot owns for background jobs. Owning it
// per slot keeps one synchronous R per job lane, so the worker's readiness
// probe still proves that no earlier request is running there, and a crashed
// or out-of-memory R is restarted without restarting the web app.

const path = require('path');
const { spawn } = require('child_process');
const rRuntime = require('./rRuntime');

const RESTART_DELAYS_MS = Object.freeze([1000, 5000, 15000, 30000]);

function findRscript(env = process.env) {
  const configured = String(env.RSCRIPT_PATH || env.RSCRIPT || '').trim();
  return configured || 'Rscript';
}

function startOwnedComputeR(options = {}) {
  const env = options.env || process.env;
  const logger = options.logger || console;
  const spawnFn = options.spawn || spawn;
  const root = options.analysisRoot || path.resolve(__dirname, '..');
  const setTimer = options.setTimeout || setTimeout;
  const label = options.label || 'R:compute';
  const childEnv = rRuntime.buildRChildEnv(env, {
    token: options.token,
    port: options.port,
    storageRoot: options.storageRoot,
    analysisRoot: env.ANALYSIS_ROOT || root,
  });
  let child = null;
  let stopped = false;
  let restarts = 0;
  let restartTimer = null;
  let startedAt = 0;

  const log = (level, text) => {
    const fn = typeof logger[level] === 'function' ? logger[level] : logger.log;
    if (typeof fn === 'function') fn.call(logger, `[${label}] ${text}`);
  };

  function launch() {
    if (stopped) return;
    startedAt = Date.now();
    child = spawnFn(findRscript(env), [path.join(root, 'r-backend', 'run.R')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
      windowsHide: true,
    });
    const current = child;
    current.stdout?.on('data', (d) => log('info', String(d).trim()));
    current.stderr?.on('data', (d) => log('warn', String(d).trim()));
    current.on('error', (error) => log('error', `could not start (${error.code || 'SPAWN_FAILED'}).`));
    current.on('exit', (code, signal) => {
      if (child === current) child = null;
      if (stopped) return;
      // A process that stayed up for a while earns a fresh back-off.
      if (Date.now() - startedAt > 60000) restarts = 0;
      const delay = RESTART_DELAYS_MS[Math.min(restarts, RESTART_DELAYS_MS.length - 1)];
      restarts += 1;
      log('warn', `exited (${signal || code}); restarting in ${Math.round(delay / 1000)}s.`);
      restartTimer = setTimer(() => { restartTimer = null; launch(); }, delay);
      if (restartTimer && typeof restartTimer.unref === 'function') restartTimer.unref();
    });
  }

  function stop() {
    stopped = true;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    const current = child;
    child = null;
    if (!current || current.exitCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const force = setTimeout(() => { try { current.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 5000);
      if (typeof force.unref === 'function') force.unref();
      current.once('exit', () => { clearTimeout(force); resolve(); });
      try { current.kill('SIGTERM'); } catch { clearTimeout(force); resolve(); }
    });
  }

  const onExit = () => { if (child) { try { child.kill('SIGKILL'); } catch { /* gone */ } } };
  process.once('exit', onExit);
  launch();
  return Object.freeze({
    stop: () => { process.removeListener('exit', onExit); return stop(); },
    get pid() { return child ? child.pid : null; },
  });
}

module.exports = { startOwnedComputeR, RESTART_DELAYS_MS };
