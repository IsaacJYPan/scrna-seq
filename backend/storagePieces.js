'use strict';

// Saved versions share their unchanged parts.
//
// Two versions of one analysis are mostly the same bytes: the count matrices
// stay, and only labels, clusters or a map change. A saved version is cut into
// pieces at points that depend on the content, so the same matrix gives the
// same pieces wherever it sits in the file. Each distinct piece is stored once
// per project, compressed, and the version keeps a list of its pieces:
//
//   projects/<project>/checkpoints/<job>/checkpoint.rds.pieces.json
//   projects/<project>/checkpoints/pieces/<sha256>.gz
//
// Putting the pieces together gives back the exact file, with the size and
// checksum already on record, so nothing that reads a version has to change.
// Pieces are never shared between projects.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const PIECES_SUFFIX = '.pieces.json';
const PIECES_FOLDER = 'pieces';
const INCOMING_SUFFIX = '.incoming.json';
const MIN_PIECE = 64 * 1024;
const MAX_PIECE = 1024 * 1024;
const CUT_MASK = 0xffffc000; // a cut every 256 KB on average
const MIN_FILE = 1024 * 1024;
const MAX_LIST_BYTES = 64 * 1024 * 1024;
const PARALLEL = 4;
const STALE_RESTORE_MS = 24 * 60 * 60 * 1000;

// Fixed table for the rolling hash. Changing it would stop new versions from
// sharing pieces with older ones (they would still open).
const GEAR = Uint32Array.from({ length: 256 }, (_, i) =>
  crypto.createHash('sha256').update(`g${i}`).digest().readUInt32LE(0));

function piecesError(code, message) {
  return Object.assign(new Error(message), { code });
}

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const piecePath = (folder, hash) => path.join(folder, `${hash}.gz`);

async function* cutPieces(handle) {
  const block = Buffer.allocUnsafe(1024 * 1024);
  const piece = Buffer.allocUnsafe(MAX_PIECE);
  let size = 0;
  let rolling = 0;
  let position = 0;
  for (;;) {
    const { bytesRead } = await handle.read(block, 0, block.length, position);
    if (!bytesRead) break;
    position += bytesRead;
    for (let i = 0; i < bytesRead; i += 1) {
      const byte = block[i];
      piece[size] = byte;
      size += 1;
      rolling = ((rolling << 1) + GEAR[byte]) >>> 0;
      if ((size >= MIN_PIECE && (rolling & CUT_MASK) === 0) || size === MAX_PIECE) {
        yield Buffer.from(piece.subarray(0, size));
        size = 0;
        rolling = 0;
      }
    }
  }
  if (size) yield Buffer.from(piece.subarray(0, size));
}

// Marks an existing piece as just used, so a sweep that is running at the same
// time does not take it for unused before the new list that names it is saved.
function touchIfPresent(target) {
  try {
    const now = new Date();
    fs.utimesSync(target, now, now);
    return true;
  } catch {
    return false;
  }
}

async function writeOnce(target, bytes) {
  const partial = `${target}.partial-${crypto.randomBytes(8).toString('hex')}`;
  try {
    const handle = await fs.promises.open(partial, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(partial, target);
  } catch (error) {
    await fs.promises.unlink(partial).catch(() => {});
    throw error;
  }
}

async function readPiece(folder, entry) {
  let bytes;
  try {
    const target = piecePath(folder, entry[0]);
    if (!(await fs.promises.lstat(target)).isFile()) throw new Error('not a file');
    bytes = await gunzip(await fs.promises.readFile(target), { maxOutputLength: MAX_PIECE });
  } catch {
    throw piecesError('STORAGE_OBJECT_MISSING', 'Part of this saved version is missing.');
  }
  if (bytes.length !== entry[1] || sha256(bytes) !== entry[0]) {
    throw piecesError('STORAGE_CHECKSUM_MISMATCH', 'Part of this saved version does not match its record.');
  }
  return bytes;
}

// True for a well-formed list whose parts add up to the size it states.
function isPieceList(list) {
  return Boolean(list && list.version === 1 && Number.isSafeInteger(list.sizeBytes)
    && /^[0-9a-f]{64}$/.test(list.checksumSha256) && Array.isArray(list.pieces)
    && list.pieces.every((entry) => Array.isArray(entry) && /^[0-9a-f]{64}$/.test(entry[0])
      && Number.isSafeInteger(entry[1]) && entry[1] > 0 && entry[1] <= MAX_PIECE)
    && list.pieces.reduce((sum, entry) => sum + entry[1], 0) === list.sizeBytes);
}

// Synchronous so the callers that only ask "is it here, and how big" stay so.
function readPieceList(absolutePath, suffix = PIECES_SUFFIX) {
  const listPath = `${absolutePath}${suffix}`;
  let stat;
  try { stat = fs.lstatSync(listPath); } catch { return null; }
  if (!stat.isFile() || stat.size > MAX_LIST_BYTES) {
    throw piecesError('UNSAFE_STORAGE_PATH', 'The saved version\'s list of parts is not usable.');
  }
  let list;
  try { list = JSON.parse(fs.readFileSync(listPath, 'utf8')); } catch { list = null; }
  if (!isPieceList(list)) throw piecesError('STORAGE_CHECKSUM_MISMATCH', 'The saved version\'s list of parts is damaged.');
  return list;
}

// Pieces in order, read a few at a time.
async function* eachPiece(folder, list) {
  const pending = [];
  let next = 0;
  try {
    while (next < list.pieces.length || pending.length) {
      while (next < list.pieces.length && pending.length < PARALLEL) {
        const read = readPiece(folder, list.pieces[next]);
        read.catch(() => {}); // reported when its turn comes
        pending.push(read);
        next += 1;
      }
      yield await pending.shift();
    }
  } finally {
    await Promise.allSettled(pending);
  }
}

async function checkWhole(folder, list, onPiece = null) {
  const hash = crypto.createHash('sha256');
  for await (const bytes of eachPiece(folder, list)) {
    hash.update(bytes);
    if (onPiece) await onPiece(bytes);
  }
  if (hash.digest('hex') !== list.checksumSha256) {
    throw piecesError('STORAGE_CHECKSUM_MISMATCH', 'This saved version does not match its record.');
  }
}

// Replaces a saved file with its list of pieces. The whole file is removed
// only after it has been rebuilt from the stored pieces and matched.
async function packFile(absolutePath, folder, handle) {
  const { size } = await handle.stat();
  if (size < MIN_FILE) return null;
  const head = Buffer.alloc(2);
  await handle.read(head, 0, 2, 0);
  // Already-compressed files share nothing with each other.
  if (head[0] === 0x1f && head[1] === 0x8b) return null;

  const whole = crypto.createHash('sha256');
  const list = { version: 1, sizeBytes: 0, checksumSha256: '', pieces: [] };
  const writing = new Map();
  let addedBytes = 0;
  const store = async (hash, bytes) => {
    const target = piecePath(folder, hash);
    if (touchIfPresent(target)) return;
    const packed = await gzip(bytes, { level: 6 });
    await writeOnce(target, packed);
    addedBytes += packed.length;
  };
  try {
    for await (const bytes of cutPieces(handle)) {
      whole.update(bytes);
      const hash = sha256(bytes);
      list.pieces.push([hash, bytes.length]);
      list.sizeBytes += bytes.length;
      if (!writing.has(hash)) {
        const task = store(hash, bytes).finally(() => writing.delete(hash));
        task.catch(() => {});
        writing.set(hash, task);
      }
      if (writing.size >= PARALLEL) await Promise.race(writing.values());
    }
    await Promise.all(writing.values());
  } finally {
    await Promise.allSettled(writing.values());
  }
  if (list.sizeBytes !== size) throw piecesError('STORAGE_SOURCE_CHANGED', 'The saved version changed while it was stored.');
  list.checksumSha256 = whole.digest('hex');
  await checkWhole(folder, list);
  await writeOnce(`${absolutePath}${PIECES_SUFFIX}`, JSON.stringify(list));
  return { sizeBytes: size, addedBytes, pieces: list.pieces.length };
}

// ── Receiving a version from a connected computer ──
// The computer sends its list first and then only the pieces this project does
// not have. The list waits under another name until every piece is here and the
// whole has been checked, so an unfinished copy is never taken for the version.
async function startIncoming(absolutePath, folder, list) {
  await writeOnce(`${absolutePath}${INCOMING_SUFFIX}`,
    JSON.stringify({ version: 1, sizeBytes: list.sizeBytes, checksumSha256: list.checksumSha256, pieces: list.pieces.map(([hash, size]) => [hash, size]) }));
  return [...new Set(list.pieces.map(([hash]) => hash))].filter((hash) => !touchIfPresent(piecePath(folder, hash)));
}

// Pieces are shared by the whole project, so each is checked and packed again
// here instead of keeping the sender's compressed bytes.
async function storeIncomingPiece(folder, hash, packed) {
  let bytes;
  try { bytes = await gunzip(packed, { maxOutputLength: MAX_PIECE }); } catch { bytes = null; }
  if (!bytes || sha256(bytes) !== hash) throw piecesError('STORAGE_CHECKSUM_MISMATCH', 'Part of this saved version does not match its record.');
  const target = piecePath(folder, hash);
  if (!touchIfPresent(target)) await writeOnce(target, await gzip(bytes, { level: 6 }));
}

async function finishIncoming(absolutePath, folder) {
  const list = readPieceList(absolutePath, INCOMING_SUFFIX);
  if (!list) throw piecesError('STORAGE_OBJECT_MISSING', 'The saved version was not received.');
  await checkWhole(folder, list);
  await fs.promises.rename(`${absolutePath}${INCOMING_SUFFIX}`, `${absolutePath}${PIECES_SUFFIX}`);
  return list;
}

async function removeStaleRestores(directory) {
  for (const name of await fs.promises.readdir(directory).catch(() => [])) {
    if (!/^restored-[0-9a-f]+\.rds$/.test(name)) continue;
    const target = path.join(directory, name);
    const stat = await fs.promises.lstat(target).catch(() => null);
    if (stat?.isFile() && Date.now() - stat.mtimeMs > STALE_RESTORE_MS) await fs.promises.unlink(target).catch(() => {});
  }
}

// Rebuilds the file beside its list for as long as a reader needs it.
async function restoreFile(absolutePath, folder, list) {
  const directory = path.dirname(absolutePath);
  await removeStaleRestores(directory);
  const target = path.join(directory, `restored-${crypto.randomBytes(8).toString('hex')}.rds`);
  const handle = await fs.promises.open(target, 'wx+', 0o600);
  try {
    let position = 0;
    await checkWhole(folder, list, async (bytes) => {
      let written = 0;
      while (written < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, written, bytes.length - written, position + written);
        written += bytesWritten;
      }
      position += bytes.length;
    });
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.promises.unlink(target).catch(() => {});
    throw error;
  }
  const close = handle.close.bind(handle);
  handle.close = async () => {
    await close();
    await fs.promises.unlink(target).catch(() => {});
  };
  return { handle, path: target };
}

// The pieces back to back are one valid gzip stream, so a download can send
// them as they are, without unpacking or compressing again.
async function* packedBytes(folder, list) {
  for (const [hash] of list.pieces) yield await fs.promises.readFile(piecePath(folder, hash));
}

function packedSize(folder, list) {
  return list.pieces.reduce((sum, [hash]) => sum + fs.statSync(piecePath(folder, hash)).size, 0);
}

// ── Removing pieces no saved version uses ──
// Pieces are shared, so deleting a version only removes its list. This sweep
// keeps every piece named by any list (finished or still arriving) in the
// project, and removes the rest once they are older than `graceMs`: a piece
// written or reused within that time may belong to a version still being saved.
const SWEEP_GRACE_MS = 60 * 60 * 1000;

async function listsUnder(directory, piecesFolder, found = []) {
  for (const entry of await fs.promises.readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (target !== piecesFolder) await listsUnder(target, piecesFolder, found);
    } else if (entry.isFile() && (entry.name.endsWith(PIECES_SUFFIX) || entry.name.endsWith(INCOMING_SUFFIX))) {
      found.push(target);
    }
  }
  return found;
}

async function sweepUnusedPieces(checkpointsFolder, { graceMs = SWEEP_GRACE_MS, now = Date.now() } = {}) {
  const folder = path.join(checkpointsFolder, PIECES_FOLDER);
  const names = await fs.promises.readdir(folder).catch(() => null);
  if (!names) return { removed: 0, freedBytes: 0, kept: 0 };
  const used = new Set();
  for (const listPath of await listsUnder(checkpointsFolder, folder)) {
    let list;
    try { list = JSON.parse(await fs.promises.readFile(listPath, 'utf8')); } catch { list = null; }
    // A list that cannot be read may still name pieces: keep everything.
    if (!list || !Array.isArray(list.pieces)) return { removed: 0, freedBytes: 0, kept: names.length, skipped: 'UNREADABLE_LIST' };
    for (const entry of list.pieces) if (Array.isArray(entry)) used.add(entry[0]);
  }
  let removed = 0;
  let freedBytes = 0;
  for (const name of names) {
    const match = /^([0-9a-f]{64})\.gz$/.exec(name) || /^([0-9a-f]{64})\.gz\.partial-[0-9a-f]+$/.exec(name);
    if (!match || used.has(match[1])) continue;
    const target = path.join(folder, name);
    const stat = await fs.promises.lstat(target).catch(() => null);
    if (!stat?.isFile() || now - stat.mtimeMs < graceMs) continue;
    if (await fs.promises.unlink(target).then(() => true, () => false)) {
      removed += 1;
      freedBytes += stat.size;
    }
  }
  return { removed, freedBytes, kept: names.length - removed };
}

module.exports = {
  SWEEP_GRACE_MS, sweepUnusedPieces,
  PIECES_SUFFIX, PIECES_FOLDER, INCOMING_SUFFIX, isPieceList, piecePath, startIncoming, storeIncomingPiece, finishIncoming,
  packFile, restoreFile, readPieceList, checkWhole, packedBytes, packedSize,
};
