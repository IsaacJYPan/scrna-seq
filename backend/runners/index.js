'use strict';

// Wires compute runners into the web server: the runner API, the account
// routes, the live R proxy route for users who run R on a runner, and the
// dispatcher that executes their jobs.

const fs = require('fs');
const { Readable } = require('stream');
const { createRunnerStore } = require('./runnerStore');
const { runnerApiRoutes, runnerAccountRoutes } = require('./runnerRoutes');
const { createRunnerDispatcher } = require('./runnerDispatcher');
const { capabilitiesFromHealth, listServerFiles, storageKeysInBody, createRunnerRCaller, runTask, runnerRangeReader } = require('./remoteCompute');
const { validateClassicVisiumZip } = require('../datasetValidation');

// Saved versions can be copied from the computer that wrote them to the
// server, after which any computer (or the server itself) can open them.
const CHECKPOINT_TRANSFER_MAX_BYTES = Number(process.env.CAIRN_CHECKPOINT_TRANSFER_MAX_BYTES) || 64 * 1024 * 1024 * 1024;
const CHECKPOINT_TRANSFER_TIMEOUT_MS = 2 * 60 * 60 * 1000;

// In projects with more than one member, versions saved on a connected
// computer are copied to the server by themselves, so the others can open
// them. Only versions kept in shared pieces go (an earlier whole file would be
// sent in full each time); very small ones are whole files and go too.
const AUTO_COPY_INTERVAL_MS = 20 * 1000;
const AUTO_COPY_RETRY_MS = 5 * 60 * 1000;
// Short, because a copy that is cut off continues with the pieces still missing.
const AUTO_COPY_TIMEOUT_MS = 15 * 60 * 1000;
const AUTO_COPY_WHOLE_MAX_BYTES = 8 * 1024 * 1024;
// Room always left on the server's disk, which also holds the database.
const AUTO_COPY_FREE_BYTES = 2 * 1024 * 1024 * 1024;

// See config.computeMode for what each mode means.
function resolveComputeMode(env = process.env) {
  return require('../config').computeMode(env);
}

let sharedStore = null;
function getRunnerStore(db) {
  if (!sharedStore) sharedStore = createRunnerStore({ query: db.query, connect: db.connect });
  return sharedStore;
}

function createRunnerIntegration({ db, localProvider, computeMode, deriveRStateKey, deriveRObjectStateKey, rProxy, maxResponseBytes, timeoutMs, logger = console, wakeSource = null }) {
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
      const name = runner.name ? `"${runner.name}"` : 'The computer that runs your analyses';
      const instead = computeMode === 'runner' ? '' : ' Or choose This app\'s server under Compute to run here instead.';
      res.status(503).json({ error: `${name} is offline. Start the runner on it and try again.${instead}`, code: 'RUNNER_OFFLINE' });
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
      console.warn('[runners] live R request failed:', req.method, String(req.url).split('?')[0], error && (error.code || error.message));
      return rProxy.sendRProxyFailure(res, 502, 'R service is unavailable or exceeded its deadline.');
    }
    const upstream = Readable.from([Buffer.from(String(value.bodyText || ''), 'utf8')]);
    upstream.statusCode = Number(value.status) || 502;
    upstream.headers = {};
    rProxy.handleBoundedRProxyResponse(upstream, req, res);
    return undefined;
  }

  const dispatcher = enabled
    ? createRunnerDispatcher({ db, store, localProvider, deriveRObjectStateKey, logger, copySharedVersions, wakeSource })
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
    let holder = await checkpointHolder(projectId, analysisObjectId);
    // A copy on the person's default computer lets the run go there.
    if (holder && holder.copies.length) {
      const preferred = await store.getDefaultRunnerForUser(userId);
      if (preferred && holder.copies.includes(preferred.id)) holder = null;
    }
    // Runs never go to another person's computer.
    if (holder && holder.ownerUserId !== Number(userId)) {
      throw Object.assign(new Error('The input result is stored on another member\'s computer. Ask them to run this study, or choose another input.'),
        { code: 'INPUT_NOT_APPLICABLE', status: 409 });
    }
    if (holder?.revoked) {
      throw Object.assign(new Error(`The input result is stored on ${computerLabel(holder)}, which is not connected. Connect it again on the Compute page, or choose another input.`),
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

  // The newest available checkpoint behind a saved version, with the computer
  // whose job wrote it (null runner_id when the server wrote it).
  async function checkpointRecord(projectId, analysisObjectId) {
    if (!analysisObjectId || !projectId) return null;
    const { rows } = await db.query(
      `SELECT a.id, a.storage_uri, a.size_bytes, a.checksum_sha256,
              j.runner_id, r.name, r.revoked_at, r.owner_user_id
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
    return rows[0] || null;
  }

  // True when the server holds a complete copy of the checkpoint file.
  function heldOnServer(record) {
    if (!localProvider || !record || typeof record.storage_uri !== 'string') return false;
    try {
      const size = localProvider.sizeOf(record.storage_uri);
      return size !== null && (record.size_bytes === null || record.size_bytes === undefined || size === Number(record.size_bytes));
    } catch {
      return false;
    }
  }

  // Checkpoints stay on the computer whose job wrote them until they are
  // copied to the server. Returns that computer for a saved version, or null
  // when the server holds it (wrote it, or has a copy).
  async function checkpointHolder(projectId, analysisObjectId) {
    if (!enabled) return null;
    const holder = await checkpointRecord(projectId, analysisObjectId);
    if (!holder || !holder.runner_id || heldOnServer(holder)) return null;
    const copies = (await computerCopies(holder.id)).map((copy) => copy.id);
    return { id: holder.runner_id, artifactId: holder.id, name: holder.name, revoked: Boolean(holder.revoked_at), ownerUserId: Number(holder.owner_user_id), copies };
  }

  // Other connected computers that hold a copy of a saved version, made with
  // Copy to this computer.
  async function computerCopies(artifactId) {
    const { rows } = await db.query(
      `SELECT c.runner_id AS id, r.name FROM checkpoint_runner_copies c
         JOIN compute_runners r ON r.id = c.runner_id AND r.revoked_at IS NULL
        WHERE c.artifact_id = $1 ORDER BY c.copied_at`,
      [String(artifactId)]
    );
    return rows;
  }

  // Copies of saved versions in progress, by checkpoint artifact id.
  const transfers = new Map();

  // Where a saved version is kept, and whether a copy to the server is
  // running or failed. Anyone who may see the saved version may ask.
  async function describeCheckpointPlacement(projectId, analysisObjectId, userId = null) {
    const record = enabled ? await checkpointRecord(projectId, analysisObjectId) : null;
    if (!record) return { location: 'server', transfer: null };
    const transfer = transfers.get(record.id) || null;
    if (!record.runner_id || heldOnServer(record)) {
      return { location: 'server', transfer: transfer && transfer.state === 'copying' ? null : transfer && { state: transfer.state } };
    }
    const relay = relays.get(record.id) || null;
    return {
      location: 'computer',
      computer: { id: record.runner_id, name: record.name || null, connected: !record.revoked_at, yours: Number(record.owner_user_id) === Number(userId) },
      copies: (await computerCopies(record.id)).map((copy) => ({ id: copy.id, name: copy.name || null })),
      sizeBytes: record.size_bytes === null ? null : Number(record.size_bytes),
      transfer: transfer && { state: transfer.state, startedAt: transfer.startedAt, error: transfer.error || null },
      computerTransfer: relay && { state: relay.state, to: relay.to, startedAt: relay.startedAt, error: relay.error || null },
    };
  }

  // The checks before a saved version leaves the computer that holds it.
  async function assertHolderCanSend(record, userId) {
    const place = record.name ? `"${record.name}"` : 'another computer';
    if (Number(record.owner_user_id) !== Number(userId)) {
      throw Object.assign(new Error(`This saved version is stored on ${place}, which belongs to another member. Ask them to copy it to the server.`),
        { code: 'INPUT_NOT_APPLICABLE', status: 403 });
    }
    if (record.revoked_at) {
      throw Object.assign(new Error(`This saved version is stored on ${place}, which is not connected. Connect it again on the Compute page, then copy it.`),
        { code: 'INPUT_CHANGED', status: 409 });
    }
    if (!(await store.listActiveRunnerIds()).includes(record.runner_id)) {
      throw Object.assign(new Error(`This saved version is stored on ${place}, which is offline. Start the runner there, then try again.`),
        { code: 'RUNNER_OFFLINE', status: 503 });
    }
    const size = record.size_bytes === null ? null : Number(record.size_bytes);
    if (size !== null && size > CHECKPOINT_TRANSFER_MAX_BYTES) {
      throw Object.assign(new Error('This saved version is larger than the server accepts for copies.'), { code: 'UPLOAD_TOO_LARGE', status: 413 });
    }
  }

  // Copies to another of the person's computers, by checkpoint artifact id.
  const relays = new Map();

  // Copies a saved version to the person's default computer. Computers only
  // connect out to the server, so the version passes through it: the holder
  // sends it (only the pieces the server lacks), the default computer fetches
  // it, and the server's copy is dropped again unless the project is shared
  // (shared projects keep versions on the server for the other members).
  async function startCopyToComputer(userId, projectId, analysisObjectId) {
    if (!enabled) throw Object.assign(new Error('Saved versions are already kept on this server.'), { code: 'TRANSFER_NOT_NEEDED', status: 409 });
    const record = await checkpointRecord(projectId, analysisObjectId);
    if (!record) throw Object.assign(new Error('This analysis has no saved version.'), { code: 'NO_CHECKPOINT_ARTIFACT', status: 404 });
    const target = await store.getDefaultRunnerForUser(userId);
    if (!target) {
      throw Object.assign(new Error('Connect a computer on the Compute page first.'), { code: 'RUNNER_REQUIRED', status: 409 });
    }
    const here = record.runner_id === target.id || (await computerCopies(record.id)).some((copy) => copy.id === target.id);
    if (here || relays.get(record.id)?.state === 'copying') return describeCheckpointPlacement(projectId, analysisObjectId, userId);
    if (!target.online) {
      throw Object.assign(new Error(`${target.name ? `"${target.name}"` : 'Your computer'} is offline. Start the runner there, then try again.`),
        { code: 'RUNNER_OFFLINE', status: 503 });
    }
    const onServer = !record.runner_id || heldOnServer(record);
    if (!onServer) await assertHolderCanSend(record, userId);
    const size = record.size_bytes === null ? null : Number(record.size_bytes);
    if (size === null || size <= 0) {
      throw Object.assign(new Error('This saved version has no recorded size, so it cannot be copied.'), { code: 'INPUT_CHANGED', status: 409 });
    }
    const entry = { state: 'copying', to: { id: target.id, name: target.name || null }, startedAt: new Date().toISOString() };
    relays.set(record.id, entry);
    entry.promise = (async () => {
      try {
        if (!onServer) {
          const sent = copyVersion(record);
          await sent.promise;
          if (sent.state !== 'done') throw Object.assign(new Error(sent.error || 'The copy did not finish.'), { code: sent.code });
        }
        const value = await runTask(store, target.id, 'storage.fetch', { key: record.storage_uri, sizeBytes: size }, CHECKPOINT_TRANSFER_TIMEOUT_MS);
        if (!value || Number(value.sizeBytes) !== size || (record.checksum_sha256 && value.checksumSha256 !== record.checksum_sha256)) {
          await runTask(store, target.id, 'storage.remove', { key: record.storage_uri }, 60000).catch(() => {});
          throw Object.assign(new Error('The copy on your computer does not match the saved version.'), { code: 'CHECKSUM_MISMATCH' });
        }
        await db.query(
          `INSERT INTO checkpoint_runner_copies (artifact_id, runner_id, size_bytes, checksum_sha256)
           VALUES ($1, $2, $3, $4) ON CONFLICT (artifact_id, runner_id) DO NOTHING`,
          [record.id, target.id, size, value.checksumSha256 || null]
        );
        if (!onServer && localProvider) {
          const { rows } = await db.query('SELECT count(*)::int AS n FROM project_members WHERE project_id = $1', [String(projectId)]);
          if (Number(rows[0]?.n) <= 1) {
            try { localProvider.remove(record.storage_uri); } catch { /* the sweep tidies later */ }
            transfers.delete(record.id);
          }
        }
        entry.state = 'done';
      } catch (error) {
        entry.state = 'failed';
        entry.error = error && error.code === 'UPLOAD_TOO_LARGE'
          ? 'The saved version is larger than the server accepts for copies.'
          : 'The copy did not finish. Check that both computers are running, then try again.';
        logger.warn(`[runners] copy to another computer failed (${(error && error.code) || 'error'}).`);
      }
    })();
    return describeCheckpointPlacement(projectId, analysisObjectId, userId);
  }

  // Copies a saved version from the owner's computer that holds it to the
  // server, in the background. Only the owner of that computer may start it,
  // and only while it is online.
  async function startCheckpointTransfer(userId, projectId, analysisObjectId) {
    if (!enabled) throw Object.assign(new Error('Saved versions are already kept on this server.'), { code: 'TRANSFER_NOT_NEEDED', status: 409 });
    const record = await checkpointRecord(projectId, analysisObjectId);
    if (!record) throw Object.assign(new Error('This analysis has no saved version.'), { code: 'NO_CHECKPOINT_ARTIFACT', status: 404 });
    if (!record.runner_id || heldOnServer(record)) return describeCheckpointPlacement(projectId, analysisObjectId, userId);
    await assertHolderCanSend(record, userId);
    copyVersion(record);
    return describeCheckpointPlacement(projectId, analysisObjectId, userId);
  }

  // Runs one copy, or joins the one already running for this version. An
  // automatic copy does not send a large whole file; if a person asks for that
  // version meanwhile, it does.
  function copyVersion(record, { automatic = false } = {}) {
    const existing = transfers.get(record.id);
    if (existing && existing.state === 'copying') {
      if (!automatic) existing.automatic = false;
      return existing;
    }
    const size = record.size_bytes === null ? null : Number(record.size_bytes);
    const entry = { state: 'copying', startedAt: new Date().toISOString(), automatic };
    transfers.set(record.id, entry);
    entry.promise = (async () => {
      try {
        const expected = { sizeBytes: size === null ? undefined : size, checksumSha256: record.checksum_sha256 || undefined };
        const send = (auto) => runTask(store, record.runner_id, 'storage.upload', {
          key: record.storage_uri,
          maxBytes: auto ? AUTO_COPY_WHOLE_MAX_BYTES : CHECKPOINT_TRANSFER_MAX_BYTES,
          timeoutMs: auto ? AUTO_COPY_TIMEOUT_MS : CHECKPOINT_TRANSFER_TIMEOUT_MS,
          // A version in pieces is accepted only if its record can be checked.
          ...(size !== null && record.checksum_sha256 ? { pieces: true, sizeBytes: size, checksumSha256: record.checksum_sha256 } : {}),
        }, auto ? AUTO_COPY_TIMEOUT_MS : CHECKPOINT_TRANSFER_TIMEOUT_MS);
        await send(automatic).catch((error) => {
          if (automatic && !entry.automatic) return send(false);
          throw error;
        });
        // The copy must match the checkpoint's record before anyone opens it.
        if (!(await localProvider.finishPieceCopy(record.storage_uri, expected))) {
          await localProvider.inspect(record.storage_uri, expected);
        }
        entry.state = 'done';
      } catch (error) {
        try { if (localProvider) localProvider.remove(record.storage_uri); } catch { /* best effort */ }
        entry.state = 'failed';
        entry.code = error && error.code;
        entry.error = error && error.code === 'UPLOAD_TOO_LARGE'
          ? 'The saved version is larger than the server accepts for copies.'
          : 'The copy did not finish. Check that the runner is still running, then try again.';
        if (entry.code !== 'UPLOAD_TOO_LARGE') logger.warn(`[runners] saved version copy failed (${entry.code || 'error'}).`);
      }
    })();
    return entry;
  }

  // Versions that need no more attention: on the server, or kept whole.
  const settled = new Set();
  const wholeVersions = new Set();
  const retryAfter = new Map();
  const nextAutoCopy = new Map();
  let lowDiskWarned = false;

  async function copySharedVersions(runnerId, { isStopping = () => false } = {}) {
    if (!localProvider || Date.now() < (nextAutoCopy.get(runnerId) || 0)) return;
    nextAutoCopy.set(runnerId, Date.now() + AUTO_COPY_INTERVAL_MS);
    const { rows } = await db.query(
      `SELECT a.id, a.storage_uri, a.size_bytes, a.checksum_sha256, j.runner_id
         FROM job_artifacts a
         JOIN jobs j ON j.id = a.job_id
         JOIN compute_runners r ON r.id = j.runner_id AND r.revoked_at IS NULL
         JOIN project_members owner ON owner.project_id = a.project_id AND owner.user_id = r.owner_user_id
        WHERE j.runner_id = $1 AND a.artifact_type = 'checkpoint' AND a.status = 'available'
          AND a.size_bytes > 0 AND a.size_bytes <= $2 AND a.checksum_sha256 IS NOT NULL
          AND NOT (a.id = ANY($3::text[]))
          AND EXISTS (SELECT 1 FROM project_members other
                       WHERE other.project_id = a.project_id AND other.user_id <> r.owner_user_id)
        ORDER BY a.created_at DESC LIMIT 200`,
      [runnerId, CHECKPOINT_TRANSFER_MAX_BYTES, [...settled]]
    );
    for (const record of rows) {
      if (isStopping()) return;
      if (heldOnServer(record)) { settled.add(record.id); continue; }
      if ((retryAfter.get(record.id) || 0) > Date.now()) continue;
      const disk = await fs.promises.statfs(localProvider.root).catch(() => null);
      if (disk && disk.bavail * disk.bsize - Number(record.size_bytes) < AUTO_COPY_FREE_BYTES) {
        if (!lowDiskWarned) logger.warn('[runners] the disk is nearly full, so saved versions are not being copied from connected computers.');
        lowDiskWarned = true;
        return;
      }
      lowDiskWarned = false;
      const entry = copyVersion(record, { automatic: true });
      await entry.promise;
      if (entry.state === 'done') {
        settled.add(record.id);
        if (entry.automatic) transfers.delete(record.id);
      } else if (entry.code === 'UPLOAD_TOO_LARGE') {
        // Saved before versions were kept in pieces: left for Copy to server.
        settled.add(record.id);
        wholeVersions.add(record.id);
        transfers.delete(record.id);
      } else {
        retryAfter.set(record.id, Date.now() + AUTO_COPY_RETRY_MS);
        break; // the computer may be gone; look again later
      }
    }
  }

  function sharedVersionMessage(holder) {
    if (transfers.get(holder.artifactId)?.state === 'copying') {
      return "This saved version is being copied from another member's computer. Try again in a moment.";
    }
    return wholeVersions.has(holder.artifactId)
      ? "This saved version is stored only on another member's computer. Ask them to copy it to the server, or to save the analysis again."
      : "This saved version is still on another member's computer. It is copied to the server while that computer is online, so try again later or ask them to start it.";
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
    if (runner && (runner.id === holder.id || holder.copies.includes(runner.id))) return;
    const place = computerLabel(holder);
    const error = holder.ownerUserId !== Number(userId)
      ? new Error(sharedVersionMessage(holder))
      : holder.revoked
        ? new Error(`This saved version is stored on ${place}, which is not connected. Connect it again on the Compute page to open it.`)
        : new Error(`This saved version is stored on ${place}. Copy it to the server so any computer can open it, or choose ${place} for new analyses on the Compute page.`);
    const canSend = holder.ownerUserId === Number(userId) && !holder.revoked;
    throw Object.assign(error, {
      code: 'DATA_ON_OTHER_COMPUTER',
      status: 409,
      canCopyToServer: canSend,
      // Copy to the computer new analyses run on, without keeping it on the server.
      copyToComputer: canSend && runner ? { name: runner.name || null } : null,
    });
  }

  // Input files imported from a folder on the person's default computer. The
  // runner lists only folders its owner shared there (allow-folder) and copies
  // the chosen file into its own storage; the bytes never pass through here.
  async function onlineDefaultRunner(userId) {
    const runner = enabled ? await store.getDefaultRunnerForUser(userId) : null;
    if (!runner) {
      throw Object.assign(new Error('Connect a computer on the Compute page to add files from it.'), { code: 'RUNNER_REQUIRED', status: 409 });
    }
    if (!runner.online) {
      throw Object.assign(new Error('Your computer is offline. Start the runner there and try again.'), { code: 'RUNNER_OFFLINE', status: 503 });
    }
    return runner;
  }

  const IMPORT_TASK_CODES = new Set(['IMPORT_NOT_FOUND', 'IMPORT_FOLDER_CHANGED', 'IMPORT_TOO_LARGE', 'IMPORT_SOURCE_CHANGED']);
  const importError = (error) => (IMPORT_TASK_CODES.has(error && error.code)
    ? Object.assign(new Error(error.message), { code: error.code, status: error.code === 'IMPORT_TOO_LARGE' ? 413 : 409 })
    : Object.assign(new Error('Your computer did not answer. Check that the runner is running, then try again.'), { code: 'RUNNER_TASK_FAILED', status: 502 }));

  async function listComputerFiles(userId, { extensions } = {}) {
    const runner = await onlineDefaultRunner(userId);
    let value;
    try {
      value = await runTask(store, runner.id, 'imports.list', Array.isArray(extensions) ? { extensions } : {}, 60000);
    } catch (error) { throw importError(error); }
    const name = await store.getRunnerName(runner.id).catch(() => null);
    const folders = Array.isArray(value && value.folders) ? value.folders.slice(0, 100)
      .filter((f) => Number.isInteger(f.id) && typeof f.name === 'string')
      .map((f) => ({ id: f.id, name: f.name.slice(0, 200) })) : [];
    const files = Array.isArray(value && value.files) ? value.files.slice(0, 1000)
      .filter((f) => Number.isInteger(f.folderId) && typeof f.relativePath === 'string' && f.relativePath.length <= 1024)
      .map((f) => ({
        folderId: f.folderId,
        folderName: folders.find((folder) => folder.id === f.folderId)?.name || '',
        relativePath: f.relativePath,
        name: String(f.name || '').slice(0, 255),
        sizeBytes: Number(f.sizeBytes) || 0,
        modifiedAt: typeof f.modifiedAt === 'string' ? f.modifiedAt.slice(0, 40) : null,
      })) : [];
    return { computer: { id: runner.id, name }, folders, files, truncated: Boolean(value && value.truncated) };
  }

  async function importFromComputer(userId, { folderId, folderName, relativePath, key, maxBytes }) {
    const runner = await onlineDefaultRunner(userId);
    let value;
    try {
      value = await runTask(store, runner.id, 'imports.copy', { folderId, folderName, relativePath, key, maxBytes }, CHECKPOINT_TRANSFER_TIMEOUT_MS);
    } catch (error) { throw importError(error); }
    if (!value || value.key !== key || !Number.isSafeInteger(value.sizeBytes) || value.sizeBytes <= 0 || value.sizeBytes > maxBytes
        || !/^[a-f0-9]{64}$/.test(String(value.checksumSha256 || ''))) {
      throw Object.assign(new Error('Your computer reported an incomplete copy. Try again.'), { code: 'RUNNER_TASK_FAILED', status: 502 });
    }
    return { internalStorageKey: key, sha256: value.checksumSha256, fileSizeBytes: value.sizeBytes, storedOnRunnerId: runner.id };
  }

  // The copy made when a file was added, not the original in the shared folder.
  async function reachableRunnerId(userId) {
    const runner = enabled ? await store.getDefaultRunnerForUser(userId) : null;
    return runner && runner.online ? runner.id : null;
  }

  async function removeComputerFile(runnerId, key) {
    await runTask(store, runnerId, 'storage.remove', { key }, 60000);
  }

  // A Visium ZIP added from a computer stays there, so the server checks its
  // file list through bounded reads instead of copying it. Each read returns at
  // most 1 MiB; the checker asks again for the rest.
  async function validateComputerDataset(dataset) {
    if (dataset?.fileType !== 'visium_zip') return { validationStatus: 'pending', validationErrors: null };
    const runnerId = dataset.storedOnRunnerId;
    const key = dataset.internalStorageKey;
    const size = Number(dataset.fileSizeBytes);
    const handle = runnerRangeReader({ store, runnerId, key, sizeBytes: size, mapError: importError });
    try {
      const result = await validateClassicVisiumZip(handle, size);
      return {
        validationStatus: result.valid ? 'valid' : 'invalid',
        validationErrors: result.errors,
        spatial: result.layout === 'visium_hd' ? { layout: 'visium_hd', binSizesUm: result.binSizesUm } : null,
      };
    } catch (error) {
      if (error?.code !== 'DATASET_VALIDATION_FAILED') throw error;
      return { validationStatus: 'invalid', validationErrors: [error.message] };
    }
  }

  // Input files imported on a computer stay there, so a job that reads one
  // must run on that computer, like a job reading a saved version.
  async function checkDatasetPlacement(userId, projectId, datasetIds, { executionTarget } = {}) {
    const ids = [...new Set((datasetIds || []).filter((id) => typeof id === 'string' && id))].slice(0, 200);
    if (!enabled || !ids.length) return;
    const { rows } = await db.query(
      `SELECT d.stored_on_runner_id, r.name, r.revoked_at, r.owner_user_id
         FROM datasets d JOIN compute_runners r ON r.id = d.stored_on_runner_id
        WHERE d.project_id = $1 AND d.id = ANY($2::text[])`,
      [String(projectId), ids]
    );
    if (!rows.length) return;
    const holders = [...new Map(rows.map((row) => [row.stored_on_runner_id, row])).values()];
    const label = (row) => (row.name ? `"${row.name}"` : 'another computer');
    if (holders.length > 1) {
      throw Object.assign(new Error(`These input files are kept on different computers (${holders.map(label).join(', ')}). Add them all from one computer.`),
        { code: 'DATA_ON_OTHER_COMPUTER', status: 409 });
    }
    const holder = holders[0];
    if (Number(holder.owner_user_id) !== Number(userId)) {
      throw Object.assign(new Error("This input file is kept on another member's computer. Ask them to run this analysis, or add the file again yourself."),
        { code: 'DATA_ON_OTHER_COMPUTER', status: 409 });
    }
    if (holder.revoked_at) {
      throw Object.assign(new Error(`This input file is kept on ${label(holder)}, which is not connected. Connect it again on the Compute page, or add the file again.`),
        { code: 'DATA_ON_OTHER_COMPUTER', status: 409 });
    }
    if (executionTarget && executionTarget !== 'local') {
      throw Object.assign(new Error(`This input file is kept on ${label(holder)}, so it can only be analyzed there.`),
        { code: 'DATA_ON_OTHER_COMPUTER', status: 409 });
    }
    const runner = await store.getDefaultRunnerForUser(userId);
    if (!runner || runner.id !== holder.stored_on_runner_id) {
      throw Object.assign(new Error(`This input file is kept on ${label(holder)}. Choose ${label(holder)} for new analyses on the Compute page.`),
        { code: 'DATA_ON_OTHER_COMPUTER', status: 409 });
    }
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

  // Compute status for a person whose analyses run on their connected
  // computer: what that computer's R can run. Null when their analyses run on
  // this server. Cached briefly so page loads do not each reach the runner.
  const runnerHealth = new Map();
  async function computeStatusForUser(userId) {
    if (!enabled) return null;
    const runner = await store.getDefaultRunnerForUser(userId);
    if (!runner) return computeMode === 'runner' ? { status: 'unavailable', updatedAt: null, where: 'runner', capabilities: {} } : null;
    const runnerName = await store.getRunnerName(runner.id).catch(() => null);
    // serverCanRun: a run waiting for this computer may move to the server.
    if (!runner.online) return { status: 'unavailable', updatedAt: null, where: 'runner', runnerId: runner.id, runnerName, capabilities: {}, serverCanRun: computeMode !== 'runner' };
    const cached = runnerHealth.get(runner.id);
    if (cached && Date.now() - cached.at < 30000) return { ...cached.value, runnerId: runner.id, runnerName };
    let value;
    try {
      const rApiToken = await store.getRunnerApiToken(runner.id);
      const callR = createRunnerRCaller({ store, runnerId: runner.id, rApiToken, localProvider });
      const health = await callR({ method: 'GET', path: '/health', timeoutMs: 15000 });
      value = health && health.status === 200
        ? { status: 'ready', updatedAt: new Date().toISOString(), where: 'runner', capabilities: capabilitiesFromHealth(health.body) }
        : { status: 'unknown', updatedAt: null, where: 'runner', capabilities: {} };
    } catch {
      value = { status: 'unknown', updatedAt: null, where: 'runner', capabilities: {} };
    }
    runnerHealth.set(runner.id, { at: Date.now(), value });
    return { ...value, runnerId: runner.id, runnerName };
  }

  return {
    store,
    enabled,
    computeStatusForUser,
    attestRuntimeForUser,
    describeLocalTarget,
    checkObjectPlacement,
    checkDatasetPlacement,
    describeCheckpointPlacement,
    startCheckpointTransfer,
    startCopyToComputer,
    copySharedVersions,
    computerImports: enabled ? { list: listComputerFiles, importFile: importFromComputer, validate: validateComputerDataset, reachableRunnerId, removeFile: removeComputerFile } : null,
    awaitCheckpointTransfers: () => Promise.all([...transfers.values(), ...relays.values()].map((t) => t.promise)),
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
