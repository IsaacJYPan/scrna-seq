/**
 * Internal durable storage.
 *
 * Durable project files use opaque relative keys such as:
 *   projects/<projectId>/checkpoints/<jobId>/<token>.rds
 *
 * Keys and absolute paths are server-owned. Public API responses must never
 * include either one.
 */

'use strict';

const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const fs = require('fs');
const path = require('path');
const pieces = require('./storagePieces');

function storageError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function resolveRoot(envValue, fallbackSegments) {
  const raw = envValue === undefined || envValue === null ? '' : String(envValue).trim();
  if (raw) return path.resolve(raw);
  return path.join(process.cwd(), ...fallbackSegments);
}

function vaultRoot() {
  return resolveRoot(process.env.VAULT_ROOT, ['vault']);
}

function storageRoot() {
  return resolveRoot(process.env.STORAGE_ROOT, ['data']);
}

const PROJECT_STORAGE_KINDS = new Set([
  'datasets', 'artifacts', 'checkpoints', 'reports', 'bundles', 'figures'
]);
const COMPLETION_RECEIPT_VERSION = 1;
const COMPLETION_RECEIPT_MAX_BYTES = 128 * 1024;
const COMPLETION_RECEIPT_FILE_NAME = 'completion-receipt.json';

function isSafeKeySegment(value) {
  if (typeof value !== 'string' || value === '') return false;
  if (value.includes('\0') || value.includes('%')) return false;
  return /^[A-Za-z0-9._-]+$/.test(value) && value !== '.' && value !== '..';
}

function assertSafeStorageKey(key) {
  if (typeof key !== 'string' || key === '' || key.includes('\0') || key.includes('%')) {
    throw storageError('INVALID_STORAGE_KEY', 'Invalid storage key.');
  }
  if (/^([/\\]|[A-Za-z]:|\\\\)/.test(key)) {
    throw storageError('INVALID_STORAGE_KEY', 'Storage key must be relative.');
  }
  if (key.includes('\\')) {
    throw storageError('INVALID_STORAGE_KEY', 'Storage key must use POSIX separators.');
  }
  const segments = key.split('/');
  if (segments.some((segment) => !isSafeKeySegment(segment))) {
    throw storageError('INVALID_STORAGE_KEY', 'Storage key contains an unsafe path segment.');
  }
  return segments;
}

function projectStorageKey(projectId, kind, id) {
  if (!PROJECT_STORAGE_KINDS.has(kind)) {
    throw storageError('INVALID_STORAGE_KIND', `Unknown project storage kind: ${kind}`);
  }
  if (!isSafeKeySegment(projectId)) {
    throw storageError('INVALID_STORAGE_KEY', 'Invalid projectId for storage key.');
  }
  if (!isSafeKeySegment(id)) {
    throw storageError('INVALID_STORAGE_KEY', 'Invalid resource id for storage key.');
  }
  return `projects/${projectId}/${kind}/${id}`;
}

function projectStorageFileKey(projectId, kind, id, fileName) {
  if (!isSafeKeySegment(fileName)) {
    throw storageError('INVALID_STORAGE_KEY', 'Invalid file name for storage key.');
  }
  return `${projectStorageKey(projectId, kind, id)}/${fileName}`;
}

function completionReceiptKey(projectId, jobId) {
  return projectStorageFileKey(
    String(projectId),
    'artifacts',
    String(jobId),
    COMPLETION_RECEIPT_FILE_NAME
  );
}

function parseProjectStorageKey(key) {
  let segments;
  try {
    segments = assertSafeStorageKey(key);
  } catch {
    return null;
  }
  if (segments.length < 4 || segments[0] !== 'projects') return null;
  if (!PROJECT_STORAGE_KINDS.has(segments[2])) return null;
  return {
    projectId: segments[1],
    kind: segments[2],
    resourceId: segments[3],
    fileName: segments.length > 4 ? segments.slice(4).join('/') : null,
  };
}

function isProjectStorageKey(key, { projectId, kind } = {}) {
  const parsed = parseProjectStorageKey(key);
  if (!parsed) return false;
  if (projectId !== undefined && parsed.projectId !== String(projectId)) return false;
  if (kind !== undefined && parsed.kind !== kind) return false;
  return true;
}

function isInsideRoot(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

// Recovery can inspect multi-gigabyte checkpoints while a worker claim is live.
// Hashing those files with readSync blocks the Node event loop, which also blocks
// the worker's lease-renewal timer. Stream the file instead so heartbeat timers and
// cancellation/claim-loss handling can continue while integrity is verified.
async function hashFileHandle(handle) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let position = 0;
  while (true) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  return hash.digest('hex');
}

function assertOrdinaryPathEntry(entryPath, { directory = false } = {}) {
  const stat = fs.lstatSync(entryPath);
  if (stat.isSymbolicLink()) {
    throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage cannot traverse a symbolic link or junction.');
  }
  if (directory ? !stat.isDirectory() : !stat.isFile()) {
    throw storageError('UNSAFE_STORAGE_PATH', directory
      ? 'Durable storage path contains a non-directory entry.'
      : 'Durable storage object is not a regular file.');
  }
  return stat;
}

function createLocalStorageProvider(options = {}) {
  const root = path.resolve(options.root || storageRoot());
  const sweepDelayMs = Number.isFinite(options.sweepDelayMs) ? options.sweepDelayMs : 60 * 1000;

  function resolveKey(key) {
    const segments = assertSafeStorageKey(key);
    const absolutePath = path.resolve(root, ...segments);
    if (!isInsideRoot(root, absolutePath) || absolutePath === root) {
      throw storageError('INVALID_STORAGE_KEY', 'Resolved storage path escapes the storage root.');
    }
    return absolutePath;
  }

  // Where the shared pieces of this project's saved versions live.
  function piecesFolder(key, { create = false } = {}) {
    const { projectId } = parseProjectStorageKey(key);
    const listKey = projectStorageFileKey(projectId, 'checkpoints', pieces.PIECES_FOLDER, 'piece');
    return path.dirname(create ? ensureSafeParent(listKey) : resolveKey(listKey));
  }

  // The list of pieces of a saved version that is no longer kept whole.
  function packedList(key) {
    if (!isProjectStorageKey(key, { kind: 'checkpoints' })) return null;
    const absolutePath = resolveKey(key);
    if (fs.existsSync(absolutePath)) return null;
    return pieces.readPieceList(absolutePath);
  }

  // Size of a stored file, whole or in pieces; null when it is not here.
  function sizeOf(key) {
    try {
      const stat = fs.lstatSync(resolveKey(key));
      return stat.isFile() ? stat.size : null;
    } catch { /* it may be kept in pieces */ }
    try { return packedList(key)?.sizeBytes ?? null; } catch { return null; }
  }

  // Keep a saved version as pieces shared with the project's other versions.
  // Returns null, leaving the file alone, when that would not help.
  async function packCheckpoint(key) {
    if (!isProjectStorageKey(key, { kind: 'checkpoints' })) return null;
    const absolutePath = resolveKey(key);
    if (!fs.existsSync(absolutePath)) return null;
    const { handle } = await openSafeDescendantFile(absolutePath, 'Durable storage object is missing.');
    let packed;
    try {
      packed = await pieces.packFile(absolutePath, piecesFolder(key, { create: true }), handle);
    } finally {
      await handle.close();
    }
    if (packed) await fs.promises.unlink(absolutePath);
    return packed;
  }

  function checkExpected(expected, sizeBytes, checksumSha256) {
    if (expected.sizeBytes !== undefined && expected.sizeBytes !== null
        && Number(expected.sizeBytes) !== sizeBytes) {
      throw storageError('STORAGE_SIZE_MISMATCH', 'Durable storage object size does not match its record.');
    }
    if (expected.checksumSha256
        && String(expected.checksumSha256).toLowerCase() !== checksumSha256) {
      throw storageError('STORAGE_CHECKSUM_MISMATCH', 'Durable storage object checksum does not match its record.');
    }
  }

  // A saved version kept in pieces, as one compressed download.
  function openPackedDownload(key) {
    const list = packedList(key);
    if (!list) return null;
    const folder = piecesFolder(key);
    return { sizeBytes: pieces.packedSize(folder, list), chunks: pieces.packedBytes(folder, list) };
  }

  // A saved version arriving from a connected computer: its list of pieces,
  // then the pieces not here yet (returned by the first call), then the check
  // that puts the whole in place. `expected` is the version's own record.
  async function startPieceCopy(key, list, expected) {
    if (!isProjectStorageKey(key, { kind: 'checkpoints' })) throw storageError('INVALID_STORAGE_KEY', 'Invalid checkpoint key.');
    if (!pieces.isPieceList(list)) throw storageError('STORAGE_CHECKSUM_MISMATCH', 'The saved version\'s list of parts is damaged.');
    checkExpected(expected, list.sizeBytes, list.checksumSha256);
    return pieces.startIncoming(ensureSafeParent(key), piecesFolder(key, { create: true }), list);
  }

  function putPiece(key, hash, packed) {
    return pieces.storeIncomingPiece(piecesFolder(key), hash, packed);
  }

  // Null when no pieces were sent for this version.
  async function finishPieceCopy(key, expected) {
    const absolutePath = resolveKey(key);
    const list = pieces.readPieceList(absolutePath, pieces.INCOMING_SUFFIX);
    if (!list) return null;
    checkExpected(expected, list.sizeBytes, list.checksumSha256);
    return pieces.finishIncoming(absolutePath, piecesFolder(key));
  }

  function ensureRoot() {
    fs.mkdirSync(root, { recursive: true });
    assertOrdinaryPathEntry(root, { directory: true });
  }

  function ensureSafeParent(key) {
    ensureRoot();
    const absolutePath = resolveKey(key);
    const parent = path.dirname(absolutePath);
    const relativeParent = path.relative(root, parent);
    let cursor = root;
    for (const segment of relativeParent.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, segment);
      if (!fs.existsSync(cursor)) fs.mkdirSync(cursor);
      assertOrdinaryPathEntry(cursor, { directory: true });
    }
    if (fs.existsSync(absolutePath)) assertOrdinaryPathEntry(absolutePath);
    return absolutePath;
  }

  function prepareWrite(key) {
    if (!isProjectStorageKey(key)) {
      throw storageError('INVALID_STORAGE_KEY', 'Durable writes require a project-scoped storage key.');
    }
    return ensureSafeParent(key);
  }

  async function openSafeDescendantFile(absolutePath, missingMessage) {
    let rootEntry;
    try {
      rootEntry = await fs.promises.lstat(root);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        throw storageError('STORAGE_OBJECT_MISSING', missingMessage);
      }
      throw error;
    }
    if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage root is unsafe.');
    }

    const relative = path.relative(root, absolutePath);
    const segments = relative.split(path.sep).filter(Boolean);
    let cursor = root;
    let finalEntry = null;
    for (let index = 0; index < segments.length; index += 1) {
      cursor = path.join(cursor, segments[index]);
      let entry;
      try {
        entry = await fs.promises.lstat(cursor);
      } catch (error) {
        if (error && error.code === 'ENOENT') {
          throw storageError('STORAGE_OBJECT_MISSING', missingMessage);
        }
        throw error;
      }
      if (entry.isSymbolicLink()) {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage cannot traverse a symbolic link or junction.');
      }
      if (index < segments.length - 1 && !entry.isDirectory()) {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage path contains a non-directory entry.');
      }
      if (index === segments.length - 1) {
        if (!entry.isFile()) {
          throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage object is not a regular file.');
        }
        finalEntry = entry;
      }
    }

    let handle;
    try {
      const noFollow = Number.isInteger(fs.constants.O_NOFOLLOW) ? fs.constants.O_NOFOLLOW : 0;
      handle = await fs.promises.open(absolutePath, fs.constants.O_RDONLY | noFollow);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        throw storageError('STORAGE_OBJECT_MISSING', missingMessage);
      }
      if (error && error.code === 'ELOOP') {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage object is a symbolic link.');
      }
      throw error;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage object is not a regular file.');
      }
      // Bind the opened handle to the exact final entry inspected above. This
      // closes the final-component lstat/open replacement race even where
      // O_NOFOLLOW is unavailable (notably Windows).
      if (finalEntry && Number.isFinite(finalEntry.dev) && Number.isFinite(finalEntry.ino)
          && (finalEntry.dev !== stat.dev || finalEntry.ino !== stat.ino)) {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage object changed during inspection.');
      }
      return { handle, stat };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async function putFileFromPath(sourcePath, key) {
    assertOrdinaryPathEntry(sourcePath);
    const destination = prepareWrite(key);
    if (fs.existsSync(destination)) {
      throw storageError('STORAGE_OBJECT_EXISTS', 'Durable storage object already exists.');
    }

    const partial = `${destination}.partial-${crypto.randomBytes(8).toString('hex')}`;
    try {
      await fs.promises.copyFile(sourcePath, partial, fs.constants.COPYFILE_EXCL);
      const noFollow = Number.isInteger(fs.constants.O_NOFOLLOW) ? fs.constants.O_NOFOLLOW : 0;
      const handle = await fs.promises.open(partial, fs.constants.O_RDWR | noFollow);
      let checksumSha256;
      let sizeBytes;
      try {
        const partialStat = await handle.stat();
        if (!partialStat.isFile()) {
          throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage object is not a regular file.');
        }
        sizeBytes = partialStat.size;
        await handle.sync();
        checksumSha256 = await hashFileHandle(handle);
      } finally {
        await handle.close();
      }
      await fs.promises.link(partial, destination);
      await fs.promises.unlink(partial);
      await fs.promises.unlink(sourcePath);
      return {
        key,
        checksumSha256,
        sizeBytes,
      };
    } catch (error) {
      try { await fs.promises.unlink(partial); } catch { /* best effort */ }
      throw error;
    }
  }

  // Snapshot an already authorized handle without resolving the source path
  // again. The caller owns the handle and its directory authorization checks.
  async function putFileFromHandle(source, key, options = {}) {
    const maximum = options.maxBytes;
    if (!source || typeof source.read !== 'function' || !Number.isSafeInteger(maximum) || maximum < 1 || maximum > 64 * 1024 ** 3) {
      throw storageError('INVALID_STORAGE_SOURCE', 'A bounded source file handle is required.');
    }
    const initial = await source.stat();
    const expected = options.expectedStat || initial;
    const matches = stat => stat.isFile() && ['dev','ino','size','mtimeMs','ctimeMs'].every(field => stat[field] === expected[field]);
    if (!matches(initial) || !Number.isSafeInteger(initial.size) || initial.size < 1 || initial.size > maximum) {
      throw storageError('STORAGE_SOURCE_CHANGED', 'The selected source file changed or exceeds its snapshot limit.');
    }
    const destination = prepareWrite(key);
    if (fs.existsSync(destination)) throw storageError('STORAGE_OBJECT_EXISTS', 'Durable storage object already exists.');
    // A fixed, exclusive partial name permits cleanup after process loss. A
    // separate operation owns each destination key; no other writer may reuse it.
    const partial = `${destination}.import-partial`;
    let output, linked = false, ownedPartial = false;
    const checkAbort = () => {
      if (options.signal?.aborted) throw storageError('STORAGE_SNAPSHOT_ABORTED', 'The server snapshot was interrupted.');
    };
    try {
      checkAbort();
      const noFollow = Number.isInteger(fs.constants.O_NOFOLLOW) ? fs.constants.O_NOFOLLOW : 0;
      output = await fs.promises.open(partial, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
      ownedPartial = true;
      const buffer = Buffer.allocUnsafe(1024 * 1024), hash = crypto.createHash('sha256');
      let position = 0;
      while (position < initial.size) {
        checkAbort();
        const length = Math.min(buffer.length, initial.size - position);
        const { bytesRead } = await source.read(buffer, 0, length, position);
        if (!bytesRead) throw storageError('STORAGE_SOURCE_CHANGED', 'The selected source file changed during its snapshot.');
        hash.update(buffer.subarray(0, bytesRead));
        let written = 0;
        while (written < bytesRead) {
          checkAbort();
          const result = await output.write(buffer, written, bytesRead - written, position + written);
          if (!result.bytesWritten) throw storageError('STORAGE_WRITE_FAILED', 'The server could not write its snapshot.');
          written += result.bytesWritten;
        }
        position += bytesRead;
        if (options.onProgress) await options.onProgress(position, initial.size);
      }
      // Growth and same-size changes are rejected, including restored mtime.
      const extra = await source.read(buffer, 0, 1, initial.size);
      if (extra.bytesRead || !matches(await source.stat())) throw storageError('STORAGE_SOURCE_CHANGED', 'The selected source file changed during its snapshot.');
      if (options.validateSource) await options.validateSource();
      checkAbort();
      await output.sync();
      if ((await output.stat()).size !== initial.size) throw storageError('STORAGE_WRITE_FAILED', 'The server snapshot has an invalid size.');
      await output.close(); output = null;
      // Linking instead of rename cannot replace an existing immutable version.
      await fs.promises.link(partial, destination); linked = true;
      await fs.promises.unlink(partial); ownedPartial = false;
      checkAbort();
      return { key, sizeBytes: initial.size, checksumSha256: hash.digest('hex') };
    } catch (error) {
      if (linked) try { await fs.promises.unlink(destination); } catch { /* owned destination only */ }
      throw error;
    } finally {
      if (output) await output.close().catch(() => {});
      if (ownedPartial) await fs.promises.unlink(partial).catch(() => {});
    }
  }

  async function removeImportSnapshot(key) {
    const destination = prepareWrite(key);
    // Only server-created operation keys may call this cleanup. Never traverse
    // a symlink even when a process died before closing its partial file.
    for (const target of [destination, `${destination}.import-partial`]) {
      try { assertOrdinaryPathEntry(target); await fs.promises.unlink(target); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  async function inspect(key, expected = {}) {
    const absolutePath = resolveKey(key);
    const list = packedList(key);
    if (list) {
      checkExpected(expected, list.sizeBytes, list.checksumSha256);
      await pieces.checkWhole(piecesFolder(key), list);
      return { key, sizeBytes: list.sizeBytes, checksumSha256: list.checksumSha256 };
    }
    const opened = await openSafeDescendantFile(
      absolutePath,
      'Durable storage object is missing.'
    );
    const { handle, stat } = opened;
    try {
      if (expected.sizeBytes !== undefined && expected.sizeBytes !== null
          && Number(expected.sizeBytes) !== stat.size) {
        throw storageError('STORAGE_SIZE_MISMATCH', 'Durable storage object size does not match its record.');
      }
      const checksumSha256 = await hashFileHandle(handle);
      if (expected.checksumSha256
          && String(expected.checksumSha256).toLowerCase() !== checksumSha256) {
        throw storageError('STORAGE_CHECKSUM_MISMATCH', 'Durable storage object checksum does not match its record.');
      }
      return { key, sizeBytes: stat.size, checksumSha256 };
    } finally {
      await handle.close();
    }
  }

  // Return the same verified file handle that was opened without following a
  // final symlink. Callers must close it (or create an auto-closing stream).
  // This avoids resolving an internal path a second time after verification.
  // `path` names the file while the handle is open: a saved version kept in
  // pieces is rebuilt for the reader and removed again on close.
  async function openVerifiedRead(key, expected = {}) {
    const absolutePath = resolveKey(key);
    const list = packedList(key);
    if (list) {
      checkExpected(expected, list.sizeBytes, list.checksumSha256);
      const restored = await pieces.restoreFile(absolutePath, piecesFolder(key), list);
      return { handle: restored.handle, stat: await restored.handle.stat(), checksumSha256: list.checksumSha256, path: restored.path };
    }
    const { handle, stat } = await openSafeDescendantFile(
      absolutePath,
      'Durable storage object is missing.'
    );
    try {
      if (expected.sizeBytes !== undefined && expected.sizeBytes !== null
          && Number(expected.sizeBytes) !== stat.size) {
        throw storageError('STORAGE_SIZE_MISMATCH', 'Durable storage object size does not match its record.');
      }
      const checksumSha256 = await hashFileHandle(handle);
      if (expected.checksumSha256
          && String(expected.checksumSha256).toLowerCase() !== checksumSha256) {
        throw storageError('STORAGE_CHECKSUM_MISMATCH', 'Durable storage object checksum does not match its record.');
      }
      return { handle, stat, checksumSha256, path: absolutePath };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  // Copy a stored file. `share` lets an unchanging file (the demo every guest
  // starts from) occupy its space once however many projects hold it.
  async function copyVerified(sourceKey, destinationKey, expected = {}, { share = false } = {}) {
    const opened = await openVerifiedRead(sourceKey, expected);
    const destination = prepareWrite(destinationKey);
    if (fs.existsSync(destination)) {
      await opened.handle.close();
      throw storageError('STORAGE_OBJECT_EXISTS', 'Durable storage object already exists.');
    }
    const partial = `${destination}.partial-${crypto.randomBytes(8).toString('hex')}`;
    if (share && opened.path === resolveKey(sourceKey)) {
      const linked = await fs.promises.link(opened.path, destination).then(() => true, () => false);
      if (linked) {
        await opened.handle.close();
        return { key: destinationKey, sizeBytes: opened.stat.size, checksumSha256: opened.checksumSha256 };
      }
    }
    try {
      await pipeline(
        opened.handle.createReadStream({ autoClose: false }),
        fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 })
      );
      const handle = await fs.promises.open(partial, fs.constants.O_RDWR);
      let stored;
      try {
        const stat = await handle.stat();
        await handle.sync();
        stored = {
          key: destinationKey,
          sizeBytes: stat.size,
          checksumSha256: await hashFileHandle(handle),
        };
      } finally {
        await handle.close();
      }
      if (stored.sizeBytes !== opened.stat.size
          || stored.checksumSha256 !== opened.checksumSha256) {
        throw storageError('STORAGE_CHECKSUM_MISMATCH', 'Durable storage copy failed integrity verification.');
      }
      await fs.promises.link(partial, destination);
      await fs.promises.unlink(partial);
      return stored;
    } finally {
      await opened.handle.close();
      try { await fs.promises.unlink(partial); } catch { /* best effort */ }
    }
  }

  async function readCompletionReceipt(key) {
    if (!isProjectStorageKey(key, { kind: 'artifacts' })
        || !String(key).endsWith(`/${COMPLETION_RECEIPT_FILE_NAME}`)) {
      throw storageError('INVALID_STORAGE_KEY', 'Invalid completion receipt key.');
    }
    const absolutePath = resolveKey(key);
    const { handle, stat } = await openSafeDescendantFile(
      absolutePath,
      'Completion receipt is missing.'
    );
    try {
      if (stat.size <= 0 || stat.size > COMPLETION_RECEIPT_MAX_BYTES) {
        throw storageError('RECEIPT_SIZE_INVALID', 'Completion receipt exceeds its safe size limit.');
      }
      // Read at most cap+1 from the already-open handle. This keeps the bound even
      // if the path is replaced or the file grows after the stat call.
      const bytes = Buffer.allocUnsafe(COMPLETION_RECEIPT_MAX_BYTES + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset
        );
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset === 0 || offset > COMPLETION_RECEIPT_MAX_BYTES) {
        throw storageError('RECEIPT_SIZE_INVALID', 'Completion receipt exceeds its safe size limit.');
      }
      const raw = bytes.subarray(0, offset);
      const text = raw.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(raw)) {
        throw storageError('RECEIPT_JSON_INVALID', 'Completion receipt is not valid UTF-8 JSON.');
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw storageError('RECEIPT_JSON_INVALID', 'Completion receipt is not valid JSON.');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
          || Object.getPrototypeOf(parsed) !== Object.prototype) {
        throw storageError('RECEIPT_JSON_INVALID', 'Completion receipt must be a JSON object.');
      }
      return parsed;
    } finally {
      await handle.close();
    }
  }

  function remove(key) {
    const packable = isProjectStorageKey(key, { kind: 'checkpoints' }) && !key.endsWith('.json');
    const removedList = packable ? removeFile(`${key}${pieces.PIECES_SUFFIX}`) : false;
    if (packable) removeFile(`${key}${pieces.INCOMING_SUFFIX}`);
    if (removedList) scheduleSweep(parseProjectStorageKey(key).projectId);
    return removeFile(key) || removedList;
  }

  // Remove the pieces of deleted versions that no other version uses. Runs a
  // little after a deletion, once per project however many versions went.
  const pendingSweeps = new Map();
  function scheduleSweep(projectId) {
    if (pendingSweeps.has(projectId)) return;
    const timer = setTimeout(() => {
      pendingSweeps.delete(projectId);
      sweepProject(projectId).catch(() => {});
    }, sweepDelayMs);
    timer.unref?.();
    pendingSweeps.set(projectId, timer);
  }

  async function sweepProject(projectId, options = {}) {
    const marker = resolveKey(projectStorageFileKey(projectId, 'checkpoints', pieces.PIECES_FOLDER, 'piece'));
    return pieces.sweepUnusedPieces(path.dirname(path.dirname(marker)), options);
  }

  // Versions saved whole (before pieces existed, or when packing failed) are
  // packed now. Only files untouched for `olderThanMs` are taken, so a version
  // that is still being written is never cut up under its writer.
  async function packWholeVersions({ olderThanMs = 24 * 60 * 60 * 1000, now = Date.now() } = {}) {
    const total = { packed: 0, savedBytes: 0, failed: 0 };
    const projectsRoot = path.join(root, 'projects');
    for (const project of await fs.promises.readdir(projectsRoot, { withFileTypes: true }).catch(() => [])) {
      if (!project.isDirectory()) continue;
      const checkpoints = path.join(projectsRoot, project.name, 'checkpoints');
      for (const job of await fs.promises.readdir(checkpoints, { withFileTypes: true }).catch(() => [])) {
        if (!job.isDirectory() || job.name === pieces.PIECES_FOLDER) continue;
        for (const file of await fs.promises.readdir(path.join(checkpoints, job.name), { withFileTypes: true }).catch(() => [])) {
          if (!file.isFile() || !file.name.endsWith('.rds') || file.name.startsWith('restored-')) continue;
          const stat = await fs.promises.lstat(path.join(checkpoints, job.name, file.name)).catch(() => null);
          if (!stat?.isFile() || now - stat.mtimeMs < olderThanMs) continue;
          let key;
          try { key = projectStorageFileKey(project.name, 'checkpoints', job.name, file.name); } catch { continue; }
          try {
            const packed = await packCheckpoint(key);
            if (packed) { total.packed += 1; total.savedBytes += Math.max(0, packed.sizeBytes - packed.addedBytes); }
          } catch { total.failed += 1; }
        }
      }
    }
    return total;
  }

  // Every project, for the periodic sweep that also catches pieces left by a
  // version deleted soon after it was saved, or by a save that never finished.
  async function sweepUnusedPieces(options = {}) {
    const total = { projects: 0, removed: 0, freedBytes: 0 };
    const projectsRoot = path.join(root, 'projects');
    for (const entry of await fs.promises.readdir(projectsRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      let result;
      try { result = await sweepProject(entry.name, options); } catch { continue; }
      total.projects += 1;
      total.removed += result.removed;
      total.freedBytes += result.freedBytes;
    }
    return total;
  }

  function removeFile(key) {
    if (!isProjectStorageKey(key)) {
      throw storageError('INVALID_STORAGE_KEY', 'Durable removal requires a project-scoped storage key.');
    }
    const absolutePath = resolveKey(key);
    let rootEntry;
    try {
      rootEntry = fs.lstatSync(root);
    } catch (error) {
      if (error && error.code === 'ENOENT') return false;
      throw error;
    }
    if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage root is unsafe.');
    }
    const relative = path.relative(root, absolutePath);
    let cursor = root;
    const segments = relative.split(path.sep).filter(Boolean);
    for (let index = 0; index < segments.length; index += 1) {
      cursor = path.join(cursor, segments[index]);
      let entry;
      try {
        entry = fs.lstatSync(cursor);
      } catch (error) {
        if (error && error.code === 'ENOENT') return false;
        throw error;
      }
      if (entry.isSymbolicLink()) {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable removal cannot traverse a symbolic link or junction.');
      }
      if (index < segments.length - 1 && !entry.isDirectory()) {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage path contains a non-directory entry.');
      }
      if (index === segments.length - 1 && !entry.isFile()) {
        throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage object is not a regular file.');
      }
    }
    fs.unlinkSync(absolutePath);
    return true;
  }

  return Object.freeze({
    kind: 'local',
    root,
    resolveKey,
    sizeOf,
    packCheckpoint,
    startPieceCopy,
    putPiece,
    finishPieceCopy,
    openPackedDownload,
    prepareWrite,
    putFileFromPath,
    putFileFromHandle,
    removeImportSnapshot,
    inspect,
    openVerifiedRead,
    copyVerified,
    readCompletionReceipt,
    remove,
    sweepUnusedPieces,
    packWholeVersions,
  });
}

function resolveStoragePath(key) {
  return createLocalStorageProvider().resolveKey(key);
}

module.exports = {
  PROJECT_STORAGE_KINDS,
  COMPLETION_RECEIPT_VERSION,
  COMPLETION_RECEIPT_MAX_BYTES,
  COMPLETION_RECEIPT_FILE_NAME,
  vaultRoot,
  storageRoot,
  isSafeKeySegment,
  assertSafeStorageKey,
  projectStorageKey,
  projectStorageFileKey,
  completionReceiptKey,
  parseProjectStorageKey,
  isProjectStorageKey,
  createLocalStorageProvider,
  resolveStoragePath,
};
