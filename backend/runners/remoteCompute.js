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

function storageKeysInBody(body) {
  const keys = new Set();
  if (!body || typeof body !== 'object') return keys;
  for (const field of ['storage_key', 'dataset_storage_key']) {
    const value = body[field];
    if (typeof value === 'string' && storage.isProjectStorageKey(value)) keys.add(value);
  }
  return keys;
}

// Lists the files under a server-held key (a single file or a directory such
// as a 10x matrix folder) so the runner can fetch what it is missing.
function listServerFiles(localProvider, key, limit = 2000) {
  let absolute;
  try { absolute = localProvider.resolveKey(key); } catch { return []; }
  let stat;
  try { stat = fs.lstatSync(absolute); } catch { return []; }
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

async function runTask(store, runnerId, kind, payload, timeoutMs) {
  const taskTimeout = Number(timeoutMs) + QUEUE_SLACK_MS;
  const taskId = await store.enqueueTask(runnerId, kind, payload, { timeoutMs: taskTimeout });
  const result = await store.awaitTaskResult(taskId, taskTimeout);
  if (!result || result.ok !== true) {
    const error = result && result.error ? result.error : {};
    throw codedError(error.code || 'RUNNER_TASK_FAILED', error.message || 'The compute runner could not complete the request.');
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
    try { return fs.existsSync(localProvider.resolveKey(key)); } catch { return false; }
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
    async inspect(key, expected = {}) {
      storage.assertSafeStorageKey(key);
      if (hasLocal(key)) return localProvider.inspect(key, expected);
      const value = await remote('storage.inspect', { key });
      if (expected.sizeBytes !== undefined && expected.sizeBytes !== null && Number(expected.sizeBytes) !== Number(value.sizeBytes)) {
        throw codedError('STORAGE_SIZE_MISMATCH', 'Durable storage object size does not match its record.');
      }
      if (expected.checksumSha256 && String(expected.checksumSha256).toLowerCase() !== value.checksumSha256) {
        throw codedError('STORAGE_CHECKSUM_MISMATCH', 'Durable storage object checksum does not match its record.');
      }
      return { key, sizeBytes: Number(value.sizeBytes), checksumSha256: String(value.checksumSha256) };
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

module.exports = {
  createRunnerRCaller,
  createRunnerStorageProvider,
  listServerFiles,
  storageKeysInBody,
};
