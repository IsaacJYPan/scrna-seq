'use strict';

// Wires compute runners into the web server: the runner API, the account
// routes, the live R proxy route for users who run R on a runner, and the
// dispatcher that executes their jobs.

const { Readable } = require('stream');
const { createRunnerStore } = require('./runnerStore');
const { runnerApiRoutes, runnerAccountRoutes } = require('./runnerRoutes');
const { createRunnerDispatcher } = require('./runnerDispatcher');
const { listServerFiles, storageKeysInBody, createRunnerRCaller } = require('./remoteCompute');

// See config.computeMode for what each mode means.
function resolveComputeMode(env = process.env) {
  return require('../config').computeMode(env);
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
        res.status(409).json({ error: 'Connect a computer to run analyses. Open Compute in the sidebar.', code: 'RUNNER_REQUIRED' });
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

  // The R runtime of the computer a user's agent runs would execute on, as
  // that computer reports it. Agent plans pin this identity when the runs go
  // to a runner (the user's own machine is the trust anchor there, not the
  // operator's pinned image), and the job worker re-checks it before running.
  // Resolves null when the user's analyses run on this server.
  // A plan that builds on a saved result runs on the computer holding that
  // result, which may not be the user's default.
  async function attestRuntimeForUser(userId, { projectId, analysisObjectId } = {}) {
    if (!enabled) return null;
    const holder = await checkpointHolder(projectId, analysisObjectId);
    // Runs never go to another person's computer.
    if (holder && holder.ownerUserId !== Number(userId)) {
      throw Object.assign(new Error('The input result is stored on another member\'s computer. Ask them to run this study, or choose another input.'),
        { code: 'INPUT_NOT_APPLICABLE', status: 409 });
    }
    if (holder?.revoked) {
      throw Object.assign(new Error(`The input result is stored on ${computerLabel(holder)}, which is no longer connected. Choose another input.`),
        { code: 'INPUT_CHANGED', status: 409 });
    }
    if (holder && !(await store.listActiveRunnerIds()).includes(holder.id)) {
      throw Object.assign(new Error(`The input result is stored on ${computerLabel(holder)}, which is offline. Ask its owner to start it, then plan again.`),
        { code: 'RUNNER_OFFLINE', status: 503 });
    }
    const runner = holder ? { id: holder.id, online: true } : await store.getDefaultRunnerForUser(userId);
    if (!runner) {
      if (computeMode === 'runner') {
        throw Object.assign(new Error('No computer is connected to run this analysis. Ask the project owner to connect one on the Compute page.'),
          { code: 'RUNNER_REQUIRED', status: 409 });
      }
      return null;
    }
    if (!runner.online) {
      throw Object.assign(new Error('The computer that runs these analyses is offline. Ask its owner to start the runner, then plan again.'),
        { code: 'RUNNER_OFFLINE', status: 503 });
    }
    const rApiToken = await store.getRunnerApiToken(runner.id);
    const callR = createRunnerRCaller({ store, runnerId: runner.id, rApiToken, localProvider });
    let response;
    try {
      response = await callR({ method: 'GET', path: '/runtime/workflow-trust', timeoutMs: 30000 });
    } catch {
      response = null;
    }
    if (!response || response.status !== 200 || !response.body) {
      throw Object.assign(new Error('The connected computer did not report its R installation. Ask its owner to restart the runner.'),
        { code: 'WORKFLOW_RUNTIME_UNAVAILABLE', status: 503 });
    }
    return { runnerId: runner.id, manifest: response.body };
  }

  // Checkpoints stay on the computer whose job wrote them. Returns that
  // computer for a saved version, or null when the server wrote it.
  async function checkpointHolder(projectId, analysisObjectId) {
    if (!enabled || !analysisObjectId || !projectId) return null;
    const { rows } = await db.query(
      `SELECT j.runner_id, r.name, r.revoked_at, r.owner_user_id
         FROM job_artifacts a
         JOIN jobs j ON j.id = a.job_id
         LEFT JOIN compute_runners r ON r.id = j.runner_id
        WHERE a.artifact_type = 'checkpoint' AND a.status = 'available'
          AND a.project_id = $2
          AND (a.result_analysis_object_id = $1 OR a.id = (
            SELECT e.metadata_json::jsonb ->> 'checkpointArtifactId'
              FROM analysis_object_edges e
             WHERE e.child_analysis_object_id = $1 AND e.project_id = $2 AND e.edge_type = 'checkpoint_fork'
             LIMIT 1))
        ORDER BY a.created_at ASC LIMIT 1`,
      [String(analysisObjectId), String(projectId)]
    );
    const holder = rows[0];
    if (!holder || !holder.runner_id) return null;
    return { id: holder.runner_id, name: holder.name, revoked: Boolean(holder.revoked_at), ownerUserId: Number(holder.owner_user_id) };
  }

  const computerLabel = (holder) => (holder.name ? `"${holder.name}"` : 'another computer');

  // A job that reads a saved version must run where it is stored, so a
  // submission that would go to a different computer is refused with a
  // message naming where the data is, instead of failing later on a missing
  // file.
  async function checkObjectPlacement(userId, projectId, analysisObjectId) {
    const holder = await checkpointHolder(projectId, analysisObjectId);
    if (!holder) return;
    const runner = await store.getDefaultRunnerForUser(userId);
    if (runner && runner.id === holder.id) return;
    const place = computerLabel(holder);
    const error = holder.ownerUserId !== Number(userId)
      ? new Error("This saved version is stored on another member's computer, so it can't be opened here.")
      : holder.revoked
        ? new Error(`This saved version is stored on ${place}, which is no longer connected, so it can't be opened.`)
        : new Error(`This saved version is stored on ${place}. To open it, choose ${place} for new analyses on the Compute page.`);
    throw Object.assign(error, { code: 'DATA_ON_OTHER_COMPUTER', status: 409 });
  }

  // How the "local" compute target reads for a user whose runs go to a runner.
  async function describeLocalTarget(userId) {
    if (!enabled) return {};
    const runner = await store.getDefaultRunnerForUser(userId);
    if (!runner) {
      return computeMode === 'runner'
        ? { available: false, description: 'No computer is connected. Runs need the project owner to connect one on the Compute page.' }
        : {};
    }
    const name = await store.getRunnerName(runner.id).catch(() => null);
    return {
      available: runner.online,
      runner: { id: runner.id, name, online: runner.online },
      description: runner.online
        ? `Runs execute on the sponsor's connected computer${name ? ` "${name}"` : ''}.`
        : `Runs execute on the sponsor's connected computer${name ? ` "${name}"` : ''}, which is offline. Ask its owner to start the runner.`,
    };
  }

  return {
    store,
    enabled,
    attestRuntimeForUser,
    describeLocalTarget,
    checkObjectPlacement,
    computeMode,
    apiRouter: runnerApiRoutes({ store, localProvider }),
    accountRouter: runnerAccountRoutes({ store, computeMode }),
    routeLiveRToRunner,
    startDispatcher: () => dispatcher && dispatcher.start(),
    stopDispatcher: () => {
      store.closeWaits();
      return dispatcher ? dispatcher.stop() : Promise.resolve();
    },
  };
}

module.exports = { createRunnerIntegration, resolveComputeMode, getRunnerStore };
