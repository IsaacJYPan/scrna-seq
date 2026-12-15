'use strict';

const crypto = require('crypto');

const express = require('express');
const fs = require('fs');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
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
  // Starting a pairing is rare; polling runs every few seconds while a person
  // enters the code, and several computers in one lab can share an address.
  const pairStartLimiter = createWindowLimiter({ limit: 20, windowMs: 60 * 1000 });
  const pairPollLimiter = createWindowLimiter({ limit: 120, windowMs: 60 * 1000 });

  router.post('/pair/start', pairStartLimiter, express.json({ limit: '4kb' }), async (req, res) => {
    try {
      const body = req.body || {};
      res.status(201).json(await store.startPairing({ name: body.name, platform: body.platform, computerKey: body.computerKey }));
    } catch (error) { sendError(res, error); }
  });

  router.post('/pair/poll', pairPollLimiter, express.json({ limit: '4kb' }), async (req, res) => {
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
        unconfinedR: String(req.headers['x-runner-options'] || '').split(',').map((v) => v.trim()).includes('unconfined-r'),
        touch: req.path !== '/whoami',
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

  router.post('/computer-key', express.json({ limit: '4kb' }), async (req, res) => {
    try {
      await store.rememberComputer(req.runner, req.body && req.body.computerKey);
      res.status(204).end();
    } catch (error) { sendError(res, error); }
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
      awaitedPieces.delete(req.params.taskId);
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
      if (!stat) {
        const packed = localProvider.openPackedDownload(key);
        if (packed) {
          // Already compressed on disk, so it is sent as it is.
          res.set({ 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip',
            'Content-Length': String(packed.sizeBytes), 'Cache-Control': 'no-transform' });
          return await pipeline(Readable.from(packed.chunks), res);
        }
      }
      if (!stat || !stat.isFile()) return res.status(404).json({ error: 'File not found.', code: 'FILE_NOT_FOUND' });
      res.set('Content-Type', 'application/octet-stream');
      res.set('Content-Length', String(stat.size));
      return fs.createReadStream(absolute).pipe(res);
    } catch (error) { return sendError(res, error); }
  });

  // A saved version kept in pieces (../storagePieces.js): the runner sends the
  // list, is told which pieces this project lacks, and sends only those.
  // Accepted only for an open upload task the server created, and only pieces
  // named in a list that matches the version's own record.
  const awaitedPieces = new Map(); // upload task id -> pieces still to come
  const pieceTask = async (req, res, next) => {
    try {
      const task = await store.getOpenUploadTask(req.runner.id, String(req.query.taskId || ''));
      if (!task || task.pieces !== true || task.key !== String(req.query.key || '')) {
        return res.status(404).json({ error: 'No upload was requested for that file.', code: 'UPLOAD_NOT_REQUESTED' });
      }
      req.uploadTask = task;
      return next();
    } catch (error) { return sendError(res, error); }
  };

  router.post('/files/pieces', pieceTask, express.json({ limit: '64mb' }), async (req, res) => {
    try {
      const { key, sizeBytes, checksumSha256 } = req.uploadTask;
      const missing = await localProvider.startPieceCopy(key, req.body, { sizeBytes, checksumSha256 });
      // Copies that were cut off never report back; forget the oldest.
      if (awaitedPieces.size >= 200) awaitedPieces.delete(awaitedPieces.keys().next().value);
      awaitedPieces.set(String(req.query.taskId), new Set(missing));
      return res.json({ missing });
    } catch (error) {
      if (/^STORAGE_/.test(error?.code || '')) error.status = 409;
      return sendError(res, error);
    }
  });

  // Body: any number of [32-byte sha256][4-byte length][gzip bytes].
  router.put('/files/pieces', pieceTask, express.raw({ type: 'application/octet-stream', limit: '8mb' }), async (req, res) => {
    try {
      const awaited = awaitedPieces.get(String(req.query.taskId));
      if (!awaited) return res.status(409).json({ error: 'Send the list of parts first.', code: 'PIECES_NOT_STARTED' });
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      for (let at = 0; at < body.length;) {
        const hash = body.subarray(at, at + 32).toString('hex');
        const end = at + 36 + (at + 36 <= body.length ? body.readUInt32BE(at + 32) : Infinity);
        if (end > body.length || !awaited.has(hash)) {
          return res.status(400).json({ error: 'That part was not asked for.', code: 'PIECE_NOT_REQUESTED' });
        }
        await localProvider.putPiece(req.uploadTask.key, hash, body.subarray(at + 36, end));
        awaited.delete(hash);
        at = end;
      }
      return res.status(204).end();
    } catch (error) {
      if (/^STORAGE_/.test(error?.code || '')) error.status = 409;
      return sendError(res, error);
    }
  });

  // A result file R wrote on the runner (a marker table, a figure), copied to
  // the server so people and agents can read it while the runner is offline.
  // Accepted only for the exact key of an open upload task the server created.
  router.put('/files/upload', async (req, res) => {
    let partial = null;
    try {
      const task = await store.getOpenUploadTask(req.runner.id, String(req.query.taskId || ''));
      if (!task || task.key !== String(req.query.key || '')) {
        return res.status(404).json({ error: 'No upload was requested for that file.', code: 'UPLOAD_NOT_REQUESTED' });
      }
      const maxBytes = Number(task.maxBytes) || 0;
      const declared = Number(req.headers['content-length']);
      if (!Number.isFinite(declared) || declared <= 0 || declared > maxBytes) {
        return res.status(413).json({ error: 'File exceeds the upload limit.', code: 'UPLOAD_TOO_LARGE' });
      }
      const destination = localProvider.prepareWrite(task.key);
      partial = `${destination}.upload-${crypto.randomBytes(8).toString('hex')}`;
      const out = fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 });
      let received = 0;
      await new Promise((resolve, reject) => {
        req.on('data', (chunk) => {
          received += chunk.length;
          if (received > maxBytes) { req.destroy(); reject(Object.assign(new Error('File exceeds the upload limit.'), { code: 'UPLOAD_TOO_LARGE', status: 413 })); }
        });
        req.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        req.pipe(out);
      });
      if (received !== declared) throw Object.assign(new Error('The upload was incomplete.'), { code: 'UPLOAD_INCOMPLETE', status: 400 });
      await localProvider.putFileFromPath(partial, task.key).catch((error) => {
        if (error && error.code === 'STORAGE_OBJECT_EXISTS') return null;
        throw error;
      });
      return res.status(204).end();
    } catch (error) {
      return sendError(res, error);
    } finally {
      if (partial) fs.promises.unlink(partial).catch(() => {});
    }
  });

  return router;
}

// Signed-in user's view of their runners.
const ROOT = require('path').resolve(__dirname, '..', '..');
let archivePromise = null;
function runnerArchive() {
  if (!archivePromise) {
    archivePromise = buildRunnerArchive().catch((error) => { archivePromise = null; throw error; });
  }
  return archivePromise;
}

async function buildRunnerArchive() {
  const path = require('path');
  const os = require('os');
  const { execFile } = require('child_process');
  const staging = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cairn-runner-'));
  const top = path.join(staging, 'cairn-runner');
  await fs.promises.mkdir(path.join(top, 'r-backend'), { recursive: true });
  await fs.promises.copyFile(path.join(ROOT, 'runner', 'cairn-runner.cjs'), path.join(top, 'cairn-runner.cjs'));
  await fs.promises.cp(path.join(ROOT, 'r-backend'), path.join(top, 'r-backend'), {
    recursive: true,
    filter: (source) => {
      const name = path.basename(source);
      return name !== 'tests' && !name.startsWith('Dockerfile') && !name.startsWith('.');
    },
  });
  // Lets the runner keep saved versions in pieces, as the server does.
  await fs.promises.copyFile(path.join(ROOT, 'backend', 'storagePieces.js'), path.join(top, 'storagePieces.js'));
  // The R package installer, for "install-r-packages". Left out where the
  // server was deployed without it.
  await fs.promises.copyFile(path.join(ROOT, 'desktop', 'rSetup.cjs'), path.join(top, 'rSetup.cjs')).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  await fs.promises.writeFile(path.join(top, 'README.txt'), [
    'Cairn runner',
    '',
    'Runs your Cairn analyses on this computer. Needs Node.js 20 or later and',
    'R with the Seurat packages.',
    '',
    '  node cairn-runner.cjs install-r-packages             install missing R packages',
    '  node cairn-runner.cjs pair --server <app address>   connect this computer',
    '  node cairn-runner.cjs start                          run analyses (leave it running)',
    '  node cairn-runner.cjs status | unpair',
    '',
  ].join('\n'));
  const archive = path.join(staging, 'cairn-runner.tar.gz');
  await new Promise((resolve, reject) => {
    // Run in the staging folder: GNU tar reads "C:\..." as a remote host (see ../localTar).
    execFile('tar', ['-czf', path.basename(archive), 'cairn-runner'], { cwd: staging, timeout: 120000 },
      (error) => (error ? reject(error) : resolve()));
  });
  return archive;
}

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

  // The runner for a user's own computer: the runner script and the R service
  // files it starts, as one archive (cairn-runner/). Built once per server
  // start from this server's own files, so the runner's R code matches the
  // release the server approves.
  router.get('/download', async (req, res) => {
    try {
      const archive = await runnerArchive();
      res.setHeader('Cache-Control', 'private, no-store');
      res.download(archive, 'cairn-runner.tar.gz');
    } catch {
      sendError(res, Object.assign(new Error('The runner download is unavailable on this server.'), { code: 'RUNNER_DOWNLOAD_UNAVAILABLE', status: 503 }));
    }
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
