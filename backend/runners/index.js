'use strict';

// Wires compute runners into the web server: the runner API, the account
// routes, the live R proxy route for users who run R on a runner, and the
// dispatcher that executes their jobs.

const { Readable } = require('stream');
const { createRunnerStore } = require('./runnerStore');
const { runnerApiRoutes, runnerAccountRoutes } = require('./runnerRoutes');
const { createRunnerDispatcher } = require('./runnerDispatcher');
const { listServerFiles, storageKeysInBody } = require('./remoteCompute');

const COMPUTE_MODES = new Set(['server', 'runner', 'hybrid']);

// server: R runs on the app server (the original deployment).
// runner: the app server has no R; every user connects a runner.
// hybrid: users with a runner use it; others use the server's R.
function resolveComputeMode(env = process.env) {
  const raw = String(env.CAIRN_COMPUTE_MODE || '').trim().toLowerCase();
  if (!raw) return 'hybrid';
  if (!COMPUTE_MODES.has(raw)) throw new Error('CAIRN_COMPUTE_MODE must be server, runner or hybrid.');
  return raw;
}

let sharedStore = null;
function getRunnerStore(db) {
  if (!sharedStore) sharedStore = createRunnerStore({ query: db.query, connect: db.connect });
  return sharedStore;
}

function createRunnerIntegration({ db, localProvider, computeMode, deriveRStateKey, deriveRObjectStateKey, rProxy, maxResponseBytes, timeoutMs, logger = console }) {
  const store = getRunnerStore(db);
  const enabled = computeMode !== 'server';

  // Placed in front of the http-proxy to the server's own R. A user whose
  // selected runner exists has their live R requests relayed through it; the
  // server still applies its own response sanitization.
  async function routeLiveRToRunner(req, res, next) {
    if (!enabled) return next();
    let runner;
    try {
      runner = await store.getDefaultRunnerForUser(req.user.id);
    } catch {
      return rProxy.sendRProxyFailure(res, 503, 'Compute runner lookup failed.');
    }
    if (!runner) {
      if (computeMode === 'runner') {
        res.status(409).json({ error: 'Connect a computer to run analyses. Open Settings → Compute.', code: 'RUNNER_REQUIRED' });
        return undefined;
      }
      return next();
    }
    if (!runner.online) {
      res.status(503).json({ error: 'Your compute runner is offline. Start it on your computer and try again.', code: 'RUNNER_OFFLINE' });
      return undefined;
    }
    const method = String(req.method || 'GET').toUpperCase();
    const body = method === 'POST' ? req.body : null;
    const sync = [];
    for (const key of storageKeysInBody(body)) sync.push(...listServerFiles(localProvider, key));
    let value;
    try {
      const taskId = await store.enqueueTask(runner.id, 'r.http', {
        method,
        path: req.url,
        headers: { Accept: 'application/json', 'X-Object-ID': deriveRStateKey(req.user, req.verifiedObjectId) },
        bodyText: method === 'POST' ? JSON.stringify(body) : null,
        timeoutMs,
        maxResponseBytes,
        sync,
      }, { timeoutMs: timeoutMs + 30000 });
      const result = await store.awaitTaskResult(taskId, timeoutMs + 30000);
      if (!result || result.ok !== true) throw Object.assign(new Error('runner failed'), { code: result?.error?.code });
      value = result.value;
    } catch (error) {
      if (error && error.code === 'R_RESPONSE_TOO_LARGE') return rProxy.sendRProxyFailure(res, 502, 'R response exceeded the configured size limit.');
      return rProxy.sendRProxyFailure(res, 502, 'R service is unavailable or exceeded its deadline.');
    }
    const upstream = Readable.from([Buffer.from(String(value.bodyText || ''), 'utf8')]);
    upstream.statusCode = Number(value.status) || 502;
    upstream.headers = {};
    rProxy.handleBoundedRProxyResponse(upstream, req, res);
    return undefined;
  }

  const dispatcher = enabled
    ? createRunnerDispatcher({ db, store, localProvider, deriveRObjectStateKey, logger })
    : null;

  return {
    store,
    enabled,
    computeMode,
    apiRouter: runnerApiRoutes({ store, localProvider }),
    accountRouter: runnerAccountRoutes({ store, computeMode }),
    routeLiveRToRunner,
    startDispatcher: () => dispatcher && dispatcher.start(),
    stopDispatcher: () => (dispatcher ? dispatcher.stop() : Promise.resolve()),
  };
}

module.exports = { createRunnerIntegration, resolveComputeMode, getRunnerStore };
