'use strict';

const express = require('express');
const fs = require('fs');
const storage = require('../storage');

function sendError(res, error) {
  const status = Number.isInteger(error && error.status) ? error.status : 500;
  const code = status === 500 ? 'INTERNAL_ERROR' : (error.code || 'ERROR');
  const message = status === 500 ? 'Something went wrong.' : error.message;
  res.status(status).json({ error: message, code });
}

// Small fixed-window limiter for the unauthenticated pairing endpoints.
function createWindowLimiter({ limit, windowMs }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      if (hits.size > 10000) hits.clear();
      return next();
    }
    entry.count += 1;
    if (entry.count > limit) return res.status(429).json({ error: 'Too many requests. Try again shortly.', code: 'RATE_LIMITED' });
    return next();
  };
}

// API used by the runner agent. Pairing is unauthenticated (a device code that
// only becomes useful once a signed-in user approves it); everything else
// needs the runner's bearer token.
function runnerApiRoutes({ store, localProvider }) {
  const router = express.Router();
  const pairLimiter = createWindowLimiter({ limit: 30, windowMs: 60 * 1000 });

  router.post('/pair/start', pairLimiter, express.json({ limit: '4kb' }), async (req, res) => {
    try {
      const body = req.body || {};
      res.status(201).json(await store.startPairing({ name: body.name, platform: body.platform }));
    } catch (error) { sendError(res, error); }
  });

  router.post('/pair/poll', pairLimiter, express.json({ limit: '4kb' }), async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await store.pollPairing(req.body && req.body.deviceCode));
    } catch (error) { sendError(res, error); }
  });

  router.use(async (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
    try {
      const runner = match ? await store.authenticateRunner(match[1], {
        agentVersion: req.headers['x-runner-agent-version'],
        rVersion: req.headers['x-runner-r-version'],
        platform: req.headers['x-runner-platform'],
      }) : null;
      if (!runner) return res.status(401).json({ error: 'Runner credential is missing or revoked.', code: 'RUNNER_UNAUTHORIZED' });
      req.runner = runner;
      res.set('Cache-Control', 'no-store');
      return next();
    } catch (error) { return sendError(res, error); }
  });

  router.get('/whoami', (req, res) => {
    res.json({ runnerId: req.runner.id, name: req.runner.name });
  });

  router.get('/tasks', async (req, res) => {
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    try {
      const waitMs = Math.max(0, Math.min(Number(req.query.wait) || 0, 25)) * 1000;
      const task = await store.waitForTask(req.runner.id, waitMs, { signal: controller.signal });
      if (!task) return res.status(204).end();
      if (controller.signal.aborted) {
        // The runner went away after the task was claimed; let it expire and
        // be retried by the job's lease recovery rather than lost silently.
        return undefined;
      }
      return res.json({ task });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/tasks/:taskId/result', express.json({ limit: '24mb' }), async (req, res) => {
    try {
      await store.completeTask(req.runner.id, req.params.taskId, req.body || {});
      res.status(204).end();
    } catch (error) { sendError(res, error); }
  });

  // Server-held inputs (uploaded datasets) the runner's R needs. Only files in
  // projects the runner's owner belongs to.
  router.get('/files', async (req, res) => {
    try {
      const key = String(req.query.key || '');
      const parsed = storage.isProjectStorageKey(key) ? storage.parseProjectStorageKey(key) : null;
      if (!parsed || !(await store.runnerMayReadProjectKey(req.runner, parsed.projectId))) {
        return res.status(404).json({ error: 'File not found.', code: 'FILE_NOT_FOUND' });
      }
      const absolute = localProvider.resolveKey(key);
      let stat;
      try { stat = fs.lstatSync(absolute); } catch { stat = null; }
      if (!stat || !stat.isFile()) return res.status(404).json({ error: 'File not found.', code: 'FILE_NOT_FOUND' });
      res.set('Content-Type', 'application/octet-stream');
      res.set('Content-Length', String(stat.size));
      return fs.createReadStream(absolute).pipe(res);
    } catch (error) { return sendError(res, error); }
  });

  return router;
}

// Signed-in user's view of their runners.
function runnerAccountRoutes({ store, computeMode }) {
  const router = express.Router();
  router.use(express.json({ limit: '4kb' }));

  router.get('/', async (req, res) => {
    try {
      res.json({ computeMode, runners: await store.listRunners(req.user.id) });
    } catch (error) { sendError(res, error); }
  });

  router.post('/pair', async (req, res) => {
    try {
      const body = req.body || {};
      res.status(201).json({ runner: await store.approvePairing(req.user.id, body.code, { name: body.name }) });
    } catch (error) { sendError(res, error); }
  });

  router.put('/default', async (req, res) => {
    try {
      const runnerId = req.body && typeof req.body.runnerId === 'string' ? req.body.runnerId : null;
      res.json({ defaultRunnerId: await store.setDefaultRunner(req.user.id, runnerId) });
    } catch (error) { sendError(res, error); }
  });

  router.delete('/:runnerId', async (req, res) => {
    try {
      await store.revokeRunner(req.user.id, req.params.runnerId);
      res.status(204).end();
    } catch (error) { sendError(res, error); }
  });

  return router;
}

module.exports = { runnerApiRoutes, runnerAccountRoutes };
