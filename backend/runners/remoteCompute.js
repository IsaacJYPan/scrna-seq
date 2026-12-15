'use strict';

// Server-side adapters that send R work and R-side storage operations to a
// paired compute runner. Job handlers, response sanitization and database
// writes stay on the server; the runner only relays allowlisted HTTP requests
// to its local R service and answers a few file questions about its own disk.

const fs = require('fs');
const path = require('path');
const storage = require('../storage');
const rBridge = require('../rWorkerBridge');

const QUEUE_SLACK_MS = 30000;
const DEFAULT_R_RESPONSE_LIMIT = 1024 * 1024;

function codedError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

// Collects every input storage key in an R request body, at any depth: a
// single dataset (storage_key), a multi-sample job (dataset_inputs[].storage_key)
// or a list (storage_keys). Output and receipt keys name files the runner's R
// writes, so they are skipped. Keys the server does not hold list no files.
const INPUT_KEY_FIELD = /(^|_)storage_keys?$/;
const OUTPUT_KEY_FIELD = /^(output|receipt)_storage_key$/;
function storageKeysInBody(body) {
  const keys = new Set();
  let visited = 0;
  const add = (value) => {
    if (typeof value === 'string' && storage.isProjectStorageKey(value)) keys.add(value);
  };
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8 || visited > 5000) return;
    visited += 1;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    for (const [field, value] of Object.entries(node)) {
      if (INPUT_KEY_FIELD.test(field) && !OUTPUT_KEY_FIELD.test(field)) {
        if (Array.isArray(value)) value.forEach(add);
        else add(value);
      } else if (value && typeof value === 'object') {
        walk(value, depth + 1);
      }
    }
  };
  walk(body, 0);
  return keys;
}

// Lists the files under a server-held key (a single file or a directory such
// as a 10x matrix folder) so the runner can fetch what it is missing.
function listServerFiles(localProvider, key, limit = 2000) {
  let absolute;
  try { absolute = localProvider.resolveKey(key); } catch { return []; }
  let stat;
  try { stat = fs.lstatSync(absolute); } catch {
    // A saved version kept in pieces is downloaded as the whole file.
    const sizeBytes = typeof localProvider.sizeOf === 'function' ? localProvider.sizeOf(key) : null;
    return sizeBytes === null ? [] : [{ key, sizeBytes }];
  }
  if (stat.isSymbolicLink()) return [];
  if (stat.isFile()) return [{ key, sizeBytes: stat.size }];
  if (!stat.isDirectory()) return [];
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= limit) return;
      if (!storage.isSafeKeySegment(entry.name)) continue;
      const childKey = `${prefix}/${entry.name}`;
      const childPath = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(childPath, childKey);
      else if (entry.isFile()) out.push({ key: childKey, sizeBytes: fs.statSync(childPath).size });
    }
  };
  walk(absolute, key);
  return out;
}

// What the runner's R can run, from its /health package report, in the same
// shape the server's worker reports (rRuntime.probeR).
const ENRICHMENT_HEALTH_KEYS = ['clusterProfiler', 'fgsea', 'AnnotationDbi', 'org_Hs_eg_db', 'org_Mm_eg_db', 'GO_db'];
function capabilitiesFromHealth(body) {
  const packages = body && typeof body.packages === 'object' && body.packages ? body.packages : {};
  const has = (name) => packages[name] === true || (Array.isArray(packages[name]) && packages[name][0] === true);
  return { pathwayEnrichment: ENRICHMENT_HEALTH_KEYS.every(has), cellChat: has('CellChat') };
}

async function runTask(store, runnerId, kind, payload, timeoutMs) {
  const taskTimeout = Number(timeoutMs) + QUEUE_SLACK_MS;
  const taskId = await store.enqueueTask(runnerId, kind, payload, { timeoutMs: taskTimeout });
  const result = await store.awaitTaskResult(taskId, taskTimeout);
  if (!result || result.ok !== true) {
    const error = result && result.error ? result.error : {};
    throw codedError(error.code || 'RUNNER_TASK_FAILED', error.message || 'The compute runner could not complete the request.',
      typeof error.consoleTail === 'string' ? { consoleTail: error.consoleTail.slice(-4000) } : {});
  }
  return result.value;
}

// Same contract as rWorkerBridge.createDefaultRCaller: resolves {status, body}
// and rejects with R_* codes, so every handler works unchanged.
function createRunnerRCaller({ store, runnerId, rApiToken, localProvider, maxResponseBytes = DEFAULT_R_RESPONSE_LIMIT }) {
  if (!store || !runnerId || !rApiToken) throw new Error('createRunnerRCaller requires store, runnerId and rApiToken.');
  const callR = async function callR({ method, path: target, timeoutMs, objectStateKey, body }) {
    if (!rBridge.isAllowedRBridgeTarget(method, target)) {
      throw codedError('R_BRIDGE_TARGET_REJECTED', 'Requested R bridge target is not allowlisted.');
    }
    const responseLimit = target === '/object/explore-summary' && /^(figure|study)_/.test(body?.params?.recipe || '')
      ? 12 * 1024 * 1024 : maxResponseBytes;
    const timeout = Math.min(Number(timeoutMs) || rBridge.DEFAULT_R_BRIDGE_TIMEOUT_MS, rBridge.MAX_R_BRIDGE_TIMEOUT_MS);
    const headers = { Accept: 'application/json' };
    if (typeof objectStateKey === 'string' && objectStateKey !== '') headers['X-Object-ID'] = objectStateKey;
    const sync = [];
    if (localProvider) {
      for (const key of storageKeysInBody(body)) sync.push(...listServerFiles(localProvider, key));
    }
    let value;
    try {
      value = await runTask(store, runnerId, 'r.http', {
        method,
        path: target,
        headers,
        bodyText: method === 'POST' && body !== undefined && body !== null ? JSON.stringify(body) : null,
        timeoutMs: timeout,
        maxResponseBytes: responseLimit,
        sync,
      }, timeout);
    } catch (error) {
      if (error.code === 'RUNNER_TIMEOUT' || error.code === 'R_TIMEOUT') {
        throw codedError('R_TIMEOUT', 'R runtime did not respond before the timeout.');
      }
      if (error.code === 'R_RESPONSE_TOO_LARGE') {
        throw codedError('R_RESPONSE_TOO_LARGE', 'R runtime response exceeded its safe limit.');
      }
      throw codedError('R_UNREACHABLE', 'R runtime is unreachable.');
    }
    const status = Number(value && value.status);
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw codedError('R_UNREACHABLE', 'R runtime is unreachable.');
    }
    const text = typeof value.bodyText === 'string' ? value.bodyText : '';
    if (Buffer.byteLength(text, 'utf8') > responseLimit) {
      throw codedError('R_RESPONSE_TOO_LARGE', 'R runtime response exceeded its safe limit.');
    }
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status, body: parsed };
  };
  Object.defineProperty(callR, 'verifyCompletionReceipt', {
    value: (envelope) => rBridge.verifyCompletionReceiptEnvelope(envelope, rApiToken),
    enumerable: false, configurable: false, writable: false,
  });
  return callR;
}

const RANGE_READ_MAX_BYTES = 1024 * 1024;

// A file handle (read/close) over a file kept on a computer, read in bounded
// ranges through the runner. Used to check and inspect large inputs (Visium
// ZIPs) without copying them to the server. A size change means the file was
// replaced after it was added.
function runnerRangeReader({ store, runnerId, key, sizeBytes, timeoutMs = 120000, mapError = (error) => error }) {
  const size = Number(sizeBytes);
  return {
    async read(buffer, offset, length, position) {
      const want = Math.min(length, RANGE_READ_MAX_BYTES);
      if (want < 1 || position >= size) return { bytesRead: 0, buffer };
      let value;
      try {
        value = await runTask(store, runnerId, 'storage.readRange', { key, offset: position, length: want }, timeoutMs);
      } catch (error) { throw mapError(error); }
      if (Number(value?.size) !== size || typeof value?.base64 !== 'string') {
        throw Object.assign(new Error('The file on your computer changed after it was added. Add it again.'), { code: 'RUNNER_TASK_FAILED', status: 409 });
      }
      const chunk = Buffer.from(value.base64, 'base64');
      const n = Math.min(chunk.length, want);
      chunk.copy(buffer, offset, 0, n);
      return { bytesRead: n, buffer };
    },
    async close() {},
  };
}

const ARTIFACT_PULL_MAX_BYTES = 64 * 1024 * 1024;
const ARTIFACT_PULL_TIMEOUT_MS = 10 * 60 * 1000;
const PACK_TIMEOUT_MS = 30 * 60 * 1000;

function storageErrorFrom(error) {
  const code = typeof error?.code === 'string' && /^(STORAGE_|RECEIPT_|INVALID_STORAGE_KEY|UNSAFE_STORAGE_PATH)/.test(error.code)
    ? error.code : 'STORAGE_UNAVAILABLE';
  return codedError(code, error?.message || 'Runner storage is unavailable.');
}

// Files written by R live on the runner. Files the server writes itself (small
// figure bundles) stay in server storage. Reads check the server first, then
// the runner; removals clear both.
function createRunnerStorageProvider({ store, runnerId, localProvider, timeoutMs = 120000 }) {
  const remote = (kind, payload) => runTask(store, runnerId, kind, payload, timeoutMs).catch((error) => {
    throw storageErrorFrom(error);
  });
  const hasLocal = (key) => {
    try { return fs.existsSync(localProvider.resolveKey(key)) || localProvider.sizeOf?.(key) != null; } catch { return false; }
  };
  return Object.freeze({
    kind: 'runner',
    runnerId,
    root: localProvider.root,
    resolveKey: (key) => localProvider.resolveKey(key),
    prepareWrite: (key) => localProvider.prepareWrite(key),
    putFileFromPath: (...args) => localProvider.putFileFromPath(...args),
    putFileFromHandle: (...args) => localProvider.putFileFromHandle(...args),
    openVerifiedRead: (...args) => localProvider.openVerifiedRead(...args),
    copyVerified: (...args) => localProvider.copyVerified(...args),
    removeImportSnapshot: (...args) => localProvider.removeImportSnapshot(...args),
    // An input file kept on this computer, read in ranges (see runnerRangeReader).
    openRunnerRead(key, { sizeBytes }) {
      storage.assertSafeStorageKey(key);
      return {
        handle: runnerRangeReader({ store, runnerId, key, sizeBytes, timeoutMs, mapError: storageErrorFrom }),
        stat: { size: Number(sizeBytes) },
      };
    },
    async inspect(key, expected = {}) {
      storage.assertSafeStorageKey(key);
      if (hasLocal(key)) return localProvider.inspect(key, expected);
      const value = await remote('storage.inspect', { key });
      // Result files (tables, figures) are copied to the server when a job
      // records them, so they stay readable while the runner is offline.
      // Checkpoints and other large objects stay on the runner.
      if (storage.isProjectStorageKey(key, { kind: 'artifacts' }) && Number(value.sizeBytes) > 0
          && Number(value.sizeBytes) <= ARTIFACT_PULL_MAX_BYTES
          && !String(key).endsWith(`/${storage.COMPLETION_RECEIPT_FILE_NAME}`)) {
        await runTask(store, runnerId, 'storage.upload', { key, maxBytes: ARTIFACT_PULL_MAX_BYTES }, ARTIFACT_PULL_TIMEOUT_MS)
          .catch((error) => { throw storageErrorFrom(error); });
        if (hasLocal(key)) return localProvider.inspect(key, expected);
      }
      if (expected.sizeBytes !== undefined && expected.sizeBytes !== null && Number(expected.sizeBytes) !== Number(value.sizeBytes)) {
        throw codedError('STORAGE_SIZE_MISMATCH', 'Durable storage object size does not match its record.');
      }
      if (expected.checksumSha256 && String(expected.checksumSha256).toLowerCase() !== value.checksumSha256) {
        throw codedError('STORAGE_CHECKSUM_MISMATCH', 'Durable storage object checksum does not match its record.');
      }
      return { key, sizeBytes: Number(value.sizeBytes), checksumSha256: String(value.checksumSha256) };
    },
    // Kept on the computer in pieces shared between versions, so a copy to the
    // server sends only what changed. An older runner leaves the file whole.
    async packCheckpoint(key) {
      if (!storage.isProjectStorageKey(key, { kind: 'checkpoints' }) || hasLocal(key)) return null;
      await runTask(store, runnerId, 'storage.inspect', { key, pack: true }, PACK_TIMEOUT_MS)
        .catch((error) => { throw storageErrorFrom(error); });
      return null;
    },
    async readCompletionReceipt(key) {
      if (!storage.isProjectStorageKey(key, { kind: 'artifacts' })
          || !String(key).endsWith(`/${storage.COMPLETION_RECEIPT_FILE_NAME}`)) {
        throw codedError('INVALID_STORAGE_KEY', 'Invalid completion receipt key.');
      }
      const value = await remote('storage.read', { key, maxBytes: storage.COMPLETION_RECEIPT_MAX_BYTES });
      let parsed;
      try { parsed = JSON.parse(String(value.text || '')); } catch {
        throw codedError('RECEIPT_JSON_INVALID', 'Completion receipt is not valid JSON.');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw codedError('RECEIPT_JSON_INVALID', 'Completion receipt must be a JSON object.');
      }
      return parsed;
    },
    async remove(key) {
      if (!storage.isProjectStorageKey(key)) {
        throw codedError('INVALID_STORAGE_KEY', 'Durable removal requires a project-scoped storage key.');
      }
      const local = localProvider.remove(key);
      const value = await remote('storage.remove', { key });
      return Boolean(local || (value && value.removed));
    },
  });
}

// Explanations a runner may report for a failed method run that are safe to
// show to the person or agent that asked for it.
const RUNNER_SANDBOX_EXPLANATIONS = new Set([
  'A package this method needs is not installed on this computer.',
  'The R script referenced an object or function that is not available.',
  'The R script stopped with an error. Check input names, columns, and function arguments.',
  'The method ran longer than its time limit.',
  'The method did not produce exactly its declared outputs.',
  'The R script ran longer than its time limit.',
  'An input changed during the run, so its results were discarded.',
  'The outputs exceed 50 files or 200 MB.',
]);
const SANDBOX_MAX_OUTPUT_BYTES = 200 * 1024 * 1024;

// Same contract as expertSandboxClient for approved methods and workflow steps
// (requests with declared workflowOutputs): the runner runs the script in a
// fresh R process, files the outputs in its storage, and the server copies
// them back so they are validated and served from here. The runtime digest is
// the runner's attested R identity, the one the plan pinned.
function createRunnerSandbox({ store, runnerId, callR, localProvider, timeoutMs = 6 * 60 * 60 * 1000 }) {
  const crypto = require('crypto');
  const { RUNNER_SANDBOX_POLICY_VERSION, RUNNER_CONFINED_POLICY_VERSION } = require('../expertR');

  async function runtimeDigest() {
    const identity = await callR({ method: 'GET', path: '/runtime/workflow-trust', timeoutMs: 120000 });
    const digest = identity && identity.status === 200 && identity.body ? identity.body.imageDigest : null;
    if (!/^sha256:[a-f0-9]{64}$/.test(String(digest || ''))) {
      throw codedError('WORKFLOW_RUNTIME_UNAVAILABLE', 'The computer did not report its R runtime.');
    }
    return digest;
  }

  // Agent-written R. The runner runs it in a scratch folder with writes
  // confined by the kernel (r-backend/confine.py) and returns one archive of
  // its outputs; the archive is fetched here, listed, unpacked into a private
  // folder, checked file by file, and repacked before anything is stored.
  async function runFreeForm(input) {
    if (input.environment) throw codedError('EXPERT_R_UNAVAILABLE', 'Pinned container environments do not apply to compute runners.');
    const privateInputs = Array.isArray(input.privateInputs) ? input.privateInputs : [];
    const sync = [];
    for (const item of privateInputs) sync.push(...listServerFiles(localProvider, item.internalStorageKey, 1));
    // A checkpoint copied to (or written on) the server is fetched first.
    if (input.checkpointStorageKey) sync.push(...listServerFiles(localProvider, input.checkpointStorageKey, 1));
    const sandboxImageDigest = await runtimeDigest();
    let value;
    try {
      value = await runTask(store, runnerId, 'sandbox.run', {
        freeForm: true,
        jobId: input.jobId,
        script: input.script,
        checkpointStorageKey: input.checkpointStorageKey,
        checkpointChecksumSha256: input.checkpointChecksumSha256,
        checkpointSizeBytes: input.checkpointSizeBytes,
        inputs: privateInputs.map((item) => ({ id: item.id, name: item.originalFilename, storageKey: item.internalStorageKey,
          sizeBytes: item.sizeBytes, checksumSha256: item.checksumSha256 })),
        sync,
        outputStorageKey: input.outputStorageKey,
        timeoutMs,
        // Only the person's own R may run unconfined, and only where the
        // computer's owner allowed it (cairn-runner allow-unconfined-r).
        ...(input.personAuthored === true ? { personAuthored: true } : {}),
      }, timeoutMs);
    } catch (error) {
      if (error.code === 'CONFINEMENT_UNAVAILABLE' || RUNNER_SANDBOX_EXPLANATIONS.has(error.message)) {
        const code = { CONFINEMENT_UNAVAILABLE: 'CONFINEMENT_UNAVAILABLE', EXPERT_R_TIMEOUT: 'EXPERT_R_TIMEOUT', INPUT_MODIFIED: 'INPUT_MODIFIED' }[error.code]
          || 'EXPERT_R_SCRIPT_FAILED';
        const failure = codedError(code, error.message);
        Object.defineProperty(failure, 'publicSafeHandlerError', { value: true });
        if (error.consoleTail) failure.consoleTail = error.consoleTail;
        throw failure;
      }
      throw error;
    }
    const uploadKey = `${input.outputStorageKey}-upload`;
    const bundle = value && value.bundle;
    if (!bundle || bundle.key !== uploadKey || !Number.isSafeInteger(bundle.sizeBytes) || bundle.sizeBytes > SANDBOX_MAX_OUTPUT_BYTES + 4 * 1024 * 1024) {
      throw codedError('EXPERT_R_RESULT_INVALID', 'The runner returned an invalid R result.');
    }
    await runTask(store, runnerId, 'storage.upload', { key: uploadKey, maxBytes: SANDBOX_MAX_OUTPUT_BYTES + 4 * 1024 * 1024 }, ARTIFACT_PULL_TIMEOUT_MS)
      .catch((error) => { throw storageErrorFrom(error); });
    await localProvider.inspect(uploadKey, { sizeBytes: bundle.sizeBytes, checksumSha256: bundle.checksumSha256 });
    const { collectOutputs, MAX_OUTPUT_BYTES } = require('../expertSandboxBroker');
    const { localTarCommand } = require('../localTar');
    const { execFileSync } = require('child_process');
    const os = require('os');
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'tro-runner-out-'));
    try {
      const archive = localProvider.resolveKey(uploadKey);
      const listing = execFileSync('tar', ['-tvzf', path.basename(archive)], { cwd: path.dirname(archive), encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
      let declared = 0;
      for (const line of listing.split('\n').filter(Boolean)) {
        const fields = line.trim().split(/\s+/);
        const name = fields.slice(5).join(' ');
        if (!['-', 'd'].includes(line[0]) || name.startsWith('/') || name.split('/').includes('..')) {
          throw codedError('EXPERT_R_RESULT_INVALID', 'The runner outputs contain a link, special file, or unsafe name.');
        }
        if (line[0] === '-') declared += Number(fields[2]) || 0;
      }
      if (declared > MAX_OUTPUT_BYTES) throw codedError('EXPERT_R_RESULT_INVALID', 'The runner outputs exceed the sandbox limits.');
      const outputDir = path.join(local, 'output');
      fs.mkdirSync(outputDir);
      const extract = localTarCommand('extract', archive, outputDir, ['--no-same-owner', '--no-same-permissions']);
      execFileSync('tar', extract.args, { cwd: extract.cwd, timeout: 300000 });
      let outputs;
      try { outputs = await collectOutputs(outputDir); } catch (error) {
        throw codedError('EXPERT_R_RESULT_INVALID', `The runner outputs were rejected: ${error.message}`);
      }
      const reported = new Map((Array.isArray(value.files) ? value.files : []).map((file) => [file && file.name, file]));
      if (reported.size !== outputs.files.length || outputs.files.some((file) => reported.get(file.relative)?.checksumSha256 !== file.checksumSha256)) {
        throw codedError('EXPERT_R_RESULT_INVALID', 'The runner outputs do not match what it reported.');
      }
      const repacked = path.join(local, 'expert-r-outputs.tar.gz');
      const create = localTarCommand('create', repacked, outputDir);
      execFileSync('tar', create.args, { cwd: create.cwd, timeout: 300000 });
      const stored = await localProvider.putFileFromPath(repacked, input.outputStorageKey);
      return {
        ok: true, saved: true, checksumSha256: stored.checksumSha256, sizeBytes: stored.sizeBytes,
        nFiles: outputs.files.length, outputBytes: outputs.totalBytes,
        files: outputs.files.map((file) => ({ name: file.relative, sizeBytes: file.sizeBytes, checksumSha256: file.checksumSha256 })),
        scriptSha256: crypto.createHash('sha256').update(String(input.script)).digest('hex'),
        profileId: input.profileId,
        checkpointChecksumSha256: input.checkpointChecksumSha256,
        privateInputs: privateInputs.map((item) => ({ id: item.id, sizeBytes: item.sizeBytes, checksumSha256: item.checksumSha256 })),
        sandboxImageDigest,
        resourcePolicyVersion: RUNNER_CONFINED_POLICY_VERSION,
        ...(typeof value.consoleTail === 'string' ? { consoleTail: value.consoleTail.slice(-4000) } : {}),
      };
    } finally {
      fs.rmSync(local, { recursive: true, force: true });
      try { fs.rmSync(localProvider.resolveKey(uploadKey), { force: true }); } catch { /* best effort */ }
    }
  }

  return async function runRunnerSandbox(input = {}) {
    if (!input.workflowOutputs || typeof input.workflowOutputs !== 'object') {
      return runFreeForm(input);
    }
    if (input.environment) {
      throw codedError('EXPERT_R_UNAVAILABLE', 'Pinned container environments do not apply to compute runners.');
    }
    // Earlier steps' outputs live on the server; the runner fetches and stages them.
    const stepInputs = Array.isArray(input.privateInputs) ? input.privateInputs : [];
    const sync = input.checkpointStorageKey && localProvider ? listServerFiles(localProvider, input.checkpointStorageKey, 1) : [];
    for (const item of stepInputs) if (localProvider) sync.push(...listServerFiles(localProvider, item.internalStorageKey, 1));
    const identity = await callR({ method: 'GET', path: '/runtime/workflow-trust', timeoutMs: 120000 });
    const sandboxImageDigest = identity && identity.status === 200 && identity.body ? identity.body.imageDigest : null;
    if (!/^sha256:[a-f0-9]{64}$/.test(String(sandboxImageDigest || ''))) {
      throw codedError('WORKFLOW_RUNTIME_UNAVAILABLE', 'The computer did not report its R runtime.');
    }
    let value;
    try {
      value = await runTask(store, runnerId, 'sandbox.run', {
        script: input.script,
        checkpointStorageKey: input.checkpointStorageKey,
        checkpointChecksumSha256: input.checkpointChecksumSha256,
        checkpointSizeBytes: input.checkpointSizeBytes,
        outputStorageKey: input.outputStorageKey,
        workflowOutputs: input.workflowOutputs,
        inputs: stepInputs.map((item) => ({ id: item.id, name: item.originalFilename, storageKey: item.internalStorageKey,
          sizeBytes: item.sizeBytes, checksumSha256: item.checksumSha256 })),
        timeoutMs,
        sync,
      }, timeoutMs);
    } catch (error) {
      if (RUNNER_SANDBOX_EXPLANATIONS.has(error.message)) {
        const failure = codedError(error.code === 'EXPERT_R_TIMEOUT' ? 'EXPERT_R_TIMEOUT' : 'EXPERT_R_SCRIPT_FAILED', error.message);
        Object.defineProperty(failure, 'publicSafeHandlerError', { value: true });
        if (error.consoleTail) failure.consoleTail = error.consoleTail;
        throw failure;
      }
      throw error;
    }
    const files = Array.isArray(value && value.workflowFiles) ? value.workflowFiles : [];
    let total = 0;
    for (const file of files) {
      total += Number(file && file.sizeBytes) || 0;
      if (!file || typeof file.storageKey !== 'string' || !file.storageKey.startsWith(`${input.outputStorageKey}-`)
          || !storage.isProjectStorageKey(file.storageKey, { kind: 'artifacts' }) || total > SANDBOX_MAX_OUTPUT_BYTES) {
        throw codedError('EXPERT_R_RESULT_INVALID', 'The runner returned an invalid method result.');
      }
      // Outputs are small and are read on the server (validation, previews).
      await runTask(store, runnerId, 'storage.upload', { key: file.storageKey, maxBytes: SANDBOX_MAX_OUTPUT_BYTES }, ARTIFACT_PULL_TIMEOUT_MS)
        .catch((error) => { throw storageErrorFrom(error); });
      const local = await localProvider.inspect(file.storageKey, { sizeBytes: file.sizeBytes, checksumSha256: file.checksumSha256 });
      file.sizeBytes = local.sizeBytes;
    }
    return {
      ok: true,
      saved: true,
      workflowFiles: files.map((file) => ({ name: file.name, storageKey: file.storageKey, sizeBytes: file.sizeBytes, checksumSha256: file.checksumSha256 })),
      scriptSha256: crypto.createHash('sha256').update(String(input.script)).digest('hex'),
      profileId: input.profileId,
      checkpointChecksumSha256: input.checkpointChecksumSha256,
      sandboxImageDigest,
      resourcePolicyVersion: RUNNER_SANDBOX_POLICY_VERSION,
      ...(value && typeof value.consoleTail === 'string' ? { consoleTail: value.consoleTail.slice(-4000) } : {}),
    };
  };
}

module.exports = {
  capabilitiesFromHealth,
  createRunnerSandbox,
  createRunnerRCaller,
  createRunnerStorageProvider,
  listServerFiles,
  storageKeysInBody,
  runTask,
  runnerRangeReader,
  ARTIFACT_PULL_MAX_BYTES,
};
