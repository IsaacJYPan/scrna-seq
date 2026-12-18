#!/usr/bin/env node
'use strict';

// Cairn compute runner.
//
// Runs on a machine you provide (your computer or a server you control). It
// starts the R service locally, connects out to your Cairn server and
// runs the analyses you start in the app. Your data files and R state stay on
// this machine; the server receives only the summaries the app displays.
//
//   node cairn-runner.cjs pair --server https://app.example.org [--name "Lab workstation"]
//   node cairn-runner.cjs start
//   node cairn-runner.cjs status
//   node cairn-runner.cjs unpair
//
// Only Node.js built-ins are used. Requires Node 20+ and R with the packages
// listed in desktop/rSetup.cjs (install them with: node cairn-runner.cjs install-r-packages).

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

// Keeps saved versions in pieces shared between them, with the server's own
// code: beside this file in the download, in backend/ in the desktop app and a
// checkout. Without it, versions stay whole files.
const pieces = (() => {
  const file = [path.join(__dirname, 'storagePieces.js'), path.join(__dirname, '..', 'backend', 'storagePieces.js')].find((name) => fs.existsSync(name));
  return file ? require(file) : null;
})();

const AGENT_VERSION = '0.1.0';
const HOME = path.resolve(process.env.CAIRN_RUNNER_HOME || path.join(os.homedir(), '.cairn-runner'));
const CONFIG_PATH = path.join(HOME, 'runner.json');
const MAX_PARALLEL_TASKS = 8;
const GIB = 1024 ** 3;

// With --events (used by the desktop app) the runner also prints one JSON
// status line per state change, prefixed so it is never confused with logs.
const EVENTS = process.argv.includes('--events');
const EVENT_PREFIX = '@@cairn ';

function emit(event, data = {}) {
  if (EVENTS) process.stdout.write(`${EVENT_PREFIX}${JSON.stringify({ event, ...data })}\n`);
}

function log(message) {
  process.stdout.write(`[runner] ${message}\n`);
}

function fail(message, code = 'RUNNER_FAILED') {
  emit('error', { code, message });
  process.stderr.write(`[runner] ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[name] = true;
      else { out[name] = next; i += 1; }
    } else out._.push(arg);
  }
  return out;
}

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return null; }
}

function writeConfig(value) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const tmp = `${CONFIG_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_PATH);
}

// Shows the server that this is the same computer when it is connected again, so
// the saved versions and files in this folder can be opened. Kept when the
// connection is removed. Each server gets its own value.
function computerKey(server) {
  const file = path.join(HOME, 'computer-key');
  const read = () => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };
  if (!/^[0-9a-f]{64}$/.test(read())) {
    fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${crypto.randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
  }
  return crypto.createHmac('sha256', read()).update(server).digest('hex');
}

function normalizeServer(raw) {
  let url;
  try { url = new URL(String(raw)); } catch { fail('Pass --server with the address of your Cairn server.'); }
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    fail('The server address must use https:// (http:// is allowed only for localhost).');
  }
  return url.origin;
}

async function api(config, method, route, { body, headers = {}, timeoutMs = 60000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.server}/api/runner/v1${route}`, {
      method,
      headers: {
        ...(config.runnerToken ? { Authorization: `Bearer ${config.runnerToken}` } : {}),
        'X-Runner-Agent-Version': AGENT_VERSION,
        'X-Runner-Platform': `${os.platform()}-${os.arch()}`,
        // Read each time, so a change on the desktop takes effect without a restart.
        ...(config.runnerToken && unconfinedRAllowed() ? { 'X-Runner-Options': 'unconfined-r' } : {}),
        ...(config.rVersion ? { 'X-Runner-R-Version': config.rVersion } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

// ── Pairing ──────────────────────────────────────────────────────────────
async function pair(args) {
  const server = normalizeServer(args.server || (readConfig() || {}).server);
  const name = typeof args.name === 'string' ? args.name : os.hostname();
  const start = await api({ server }, 'POST', '/pair/start', { body: { name, platform: `${os.platform()}-${os.arch()}`, computerKey: computerKey(server) } });
  if (!start.ok) fail(`Could not start pairing (HTTP ${start.status}).`, 'PAIR_START_FAILED');
  const { deviceCode, userCode, intervalSeconds } = await start.json();
  log('To connect this computer, sign in to Cairn and open Compute (the chip icon in the sidebar).');
  log(`Enter this code: ${userCode}`);
  log(`Or open: ${server}/?pair=${encodeURIComponent(userCode)}`);
  emit('pair-code', { userCode, url: `${server}/?pair=${encodeURIComponent(userCode)}` });
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, Number(intervalSeconds) || 3) * 1000));
    const poll = await api({ server }, 'POST', '/pair/poll', { body: { deviceCode } });
    if (!poll.ok) fail(`Pairing failed (HTTP ${poll.status}). Start again.`);
    const result = await poll.json();
    if (result.status === 'pending') continue;
    if (result.status === 'expired') fail('The code expired. Run pair again.', 'PAIR_EXPIRED');
    if (result.status === 'approved') {
      const approvedName = typeof result.name === 'string' && result.name ? result.name : name;
      writeConfig({ server, runnerId: result.runnerId, runnerToken: result.runnerToken, rApiToken: result.rApiToken, name: approvedName });
      log(`${result.reconnected ? 'Connected again' : 'Connected'} as "${approvedName}". Run "start" to begin accepting analyses.`);
      emit('paired', { name: approvedName });
      return;
    }
  }
}

// ── Local storage ────────────────────────────────────────────────────────
function storageRoot() {
  return path.join(HOME, 'storage');
}

function storageError(code, message) {
  return Object.assign(new Error(message), { code });
}

// Resolves a project storage key under the runner's storage root, refusing
// anything that could leave it (unsafe segments or symbolic links).
function resolveKey(key, { create = false } = {}) {
  const segments = String(key || '').split('/');
  if (segments.length < 4 || segments[0] !== 'projects'
      || segments.some((s) => !/^[A-Za-z0-9._-]+$/.test(s) || s === '.' || s === '..')) {
    throw storageError('INVALID_STORAGE_KEY', 'Invalid storage key.');
  }
  const root = storageRoot();
  fs.mkdirSync(root, { recursive: true });
  let cursor = root;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    let stat = null;
    try { stat = fs.lstatSync(cursor); } catch { stat = null; }
    if (stat && stat.isSymbolicLink()) throw storageError('UNSAFE_STORAGE_PATH', 'Storage path contains a link.');
    if (i < segments.length - 1) {
      if (!stat && create) fs.mkdirSync(cursor);
      else if (stat && !stat.isDirectory()) throw storageError('UNSAFE_STORAGE_PATH', 'Storage path is not a directory.');
    }
  }
  return cursor;
}

function statFile(key) {
  const target = resolveKey(key);
  let stat;
  try { stat = fs.lstatSync(target); } catch { throw storageError('STORAGE_OBJECT_MISSING', 'Durable storage object is missing.'); }
  if (!stat.isFile()) throw storageError('UNSAFE_STORAGE_PATH', 'Durable storage object is not a regular file.');
  return { target, stat };
}

// ── Saved versions kept in pieces ──
function isCheckpointKey(key) {
  const segments = String(key || '').split('/');
  return segments.length === 5 && segments[0] === 'projects' && segments[2] === 'checkpoints' && segments[4].endsWith('.rds');
}

function piecesFolder(key, { create = false } = {}) {
  return path.dirname(resolveKey(`projects/${String(key).split('/')[1]}/checkpoints/${pieces.PIECES_FOLDER}/piece`, { create }));
}

// The list of pieces of a version that is not kept as a whole file, or null.
function packedVersion(key) {
  if (!pieces || !isCheckpointKey(key)) return null;
  const target = resolveKey(key);
  if (fs.existsSync(target)) return null;
  const list = pieces.readPieceList(target);
  return list && { target, list, folder: piecesFolder(key) };
}

// Replaces a whole version with its pieces. It stays whole if that fails.
async function packVersion(key) {
  if (!pieces || !isCheckpointKey(key)) return;
  const { target } = statFile(key);
  try {
    const handle = await fs.promises.open(target, 'r');
    let packed;
    try { packed = await pieces.packFile(target, piecesFolder(key, { create: true }), handle); } finally { await handle.close(); }
    if (packed) await fs.promises.unlink(target);
  } catch (error) {
    log(`A saved version was kept as a whole file (${error.code || 'error'}).`);
  }
}

// Pieces no version names any more (left by deleted versions) are removed a
// minute after a deletion in that project, and every six hours for all of them.
const pendingSweeps = new Set();
function scheduleSweep(checkpointsFolder) {
  if (!pieces?.sweepUnusedPieces || pendingSweeps.has(checkpointsFolder)) return;
  pendingSweeps.add(checkpointsFolder);
  setTimeout(() => {
    pendingSweeps.delete(checkpointsFolder);
    pieces.sweepUnusedPieces(checkpointsFolder).catch(() => {});
  }, 60 * 1000).unref();
}

// Packs versions still kept whole once they are a day old, then removes unused
// pieces, in every project on this computer.
async function tidySavedVersions({ olderThanMs = 24 * 60 * 60 * 1000, now = Date.now() } = {}) {
  const total = { packed: 0, removed: 0 };
  if (!pieces?.sweepUnusedPieces) return total;
  const projectsRoot = path.join(storageRoot(), 'projects');
  for (const project of await fs.promises.readdir(projectsRoot, { withFileTypes: true }).catch(() => [])) {
    if (!project.isDirectory()) continue;
    const checkpoints = path.join(projectsRoot, project.name, 'checkpoints');
    for (const job of await fs.promises.readdir(checkpoints, { withFileTypes: true }).catch(() => [])) {
      if (!job.isDirectory() || job.name === pieces.PIECES_FOLDER) continue;
      for (const file of await fs.promises.readdir(path.join(checkpoints, job.name), { withFileTypes: true }).catch(() => [])) {
        const key = `projects/${project.name}/checkpoints/${job.name}/${file.name}`;
        if (!file.isFile() || file.name.startsWith('restored-') || !isCheckpointKey(key)) continue;
        const stat = await fs.promises.lstat(path.join(checkpoints, job.name, file.name)).catch(() => null);
        if (!stat?.isFile() || now - stat.mtimeMs < olderThanMs) continue;
        try { resolveKey(key); } catch { continue; }
        await packVersion(key);
        if (packedVersion(key)) total.packed += 1;
      }
    }
    const swept = await pieces.sweepUnusedPieces(checkpoints, { now }).catch(() => ({ removed: 0 }));
    total.removed += swept.removed;
  }
  return total;
}

// Copies a stored file to `destination`, putting a packed version together.
async function copyStored(key, destination) {
  const packed = packedVersion(key);
  if (!packed) { fs.copyFileSync(statFile(key).target, destination); return; }
  const handle = await fs.promises.open(destination, 'wx', 0o600);
  try {
    await pieces.checkWhole(packed.folder, packed.list, (bytes) => handle.writeFile(bytes));
  } finally {
    await handle.close();
  }
}

function storedSize(key) {
  return packedVersion(key)?.list.sizeBytes ?? statFile(key).stat.size;
}

async function inspectFile(key, { pack = false } = {}) {
  if (pack && !packedVersion(key)) await packVersion(key);
  const packed = packedVersion(key);
  if (packed) {
    // Packing has just checked the whole.
    if (!pack) await pieces.checkWhole(packed.folder, packed.list);
    return { key, sizeBytes: packed.list.sizeBytes, checksumSha256: packed.list.checksumSha256 };
  }
  const { target, stat } = statFile(key);
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(target).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject);
  });
  return { key, sizeBytes: stat.size, checksumSha256: hash.digest('hex') };
}

function removeFile(key) {
  const packed = packedVersion(key);
  if (packed) {
    fs.unlinkSync(`${packed.target}${pieces.PIECES_SUFFIX}`);
    scheduleSweep(path.dirname(packed.folder));
    return { removed: true };
  }
  try {
    const { target } = statFile(key);
    fs.unlinkSync(target);
    return { removed: true };
  } catch (error) {
    if (error.code === 'STORAGE_OBJECT_MISSING') return { removed: false };
    throw error;
  }
}

function readSmallFile(key, maxBytes) {
  const { target, stat } = statFile(key);
  const limit = Math.min(Number(maxBytes) || 65536, 1024 * 1024);
  if (stat.size <= 0 || stat.size > limit) throw storageError('RECEIPT_SIZE_INVALID', 'File exceeds its safe size limit.');
  return { text: fs.readFileSync(target, 'utf8') };
}

// A bounded slice of a stored file, so the server can check an input that
// stays on this computer (a Visium ZIP's file list) without copying it.
const READ_RANGE_MAX_BYTES = 1024 * 1024;
function readFileRange(key, offset, length) {
  const { target, stat } = statFile(key);
  const start = Number(offset);
  const want = Number(length);
  if (!Number.isSafeInteger(start) || start < 0 || start > stat.size
      || !Number.isSafeInteger(want) || want < 1 || want > READ_RANGE_MAX_BYTES) {
    throw storageError('READ_RANGE_INVALID', 'That part of the file cannot be read.');
  }
  const buffer = Buffer.alloc(Math.min(want, stat.size - start));
  const fd = fs.openSync(target, 'r');
  let read = 0;
  try {
    while (read < buffer.length) {
      const n = fs.readSync(fd, buffer, read, buffer.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { base64: buffer.subarray(0, read).toString('base64'), size: stat.size };
}

// Downloads server-held inputs (uploaded datasets) this machine does not have yet.
async function syncFromServer(config, files) {
  for (const file of Array.isArray(files) ? files.slice(0, 2000) : []) {
    const target = resolveKey(file.key, { create: true });
    let have = null;
    try { have = fs.lstatSync(target); } catch { have = null; }
    if (have && have.isFile() && have.size === Number(file.sizeBytes)) continue;
    if (packedVersion(file.key)?.list.sizeBytes === Number(file.sizeBytes)) continue;
    const response = await api(config, 'GET', `/files?key=${encodeURIComponent(file.key)}`, { timeoutMs: 60 * 60 * 1000 });
    if (!response.ok || !response.body) throw storageError('INPUT_DOWNLOAD_FAILED', 'Could not download an input file.');
    const partial = `${target}.download-${crypto.randomBytes(6).toString('hex')}`;
    const out = fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 });
    try {
      for await (const chunk of response.body) {
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
      }
      await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
      if (fs.statSync(partial).size !== Number(file.sizeBytes)) throw storageError('INPUT_DOWNLOAD_FAILED', 'Input file was truncated.');
      fs.renameSync(partial, target);
    } finally {
      try { fs.unlinkSync(partial); } catch { /* already moved */ }
    }
  }
}

// ── Imports from folders on this computer ─────────────────────────────────
// The owner lists folders the app may import input files from (allow-folder).
// The server can only list files in those folders and copy one of them into
// this runner's storage; nothing outside them is reachable.
const IMPORT_EXTENSIONS = ['.h5', '.zip', '.h5ad', '.h5seurat', '.rds'];
const IMPORT_LIST_LIMIT = 1000;
const IMPORT_LIST_DEPTH = 4;

function importFolders() {
  const config = readConfig();
  return Array.isArray(config && config.importFolders) ? config.importFolders.filter((value) => typeof value === 'string') : [];
}

function listImportFiles(payload = {}) {
  const wanted = Array.isArray(payload.extensions)
    ? IMPORT_EXTENSIONS.filter((ext) => payload.extensions.includes(ext)) : IMPORT_EXTENSIONS;
  const folders = importFolders();
  const files = [];
  folders.forEach((folder, folderId) => {
    const walk = (dir, prefix, depth) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= IMPORT_LIST_LIMIT) return;
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < IMPORT_LIST_DEPTH) walk(full, relativePath, depth + 1);
        } else if (entry.isFile() && wanted.includes(path.extname(entry.name).toLowerCase())) {
          let stat;
          try { stat = fs.statSync(full); } catch { continue; }
          files.push({ folderId, relativePath, name: entry.name, sizeBytes: stat.size, modifiedAt: stat.mtime.toISOString() });
        }
      }
    };
    walk(folder, '', 1);
  });
  return { folders: folders.map((folder, id) => ({ id, name: path.basename(folder) })), files, truncated: files.length >= IMPORT_LIST_LIMIT };
}

// Resolves a file inside an allowed folder, refusing anything that leaves it.
function resolveImportSource(folderId, folderName, relativePath) {
  const folders = importFolders();
  const folder = Number.isInteger(folderId) ? folders[folderId] : undefined;
  if (!folder || path.basename(folder) !== folderName) throw storageError('IMPORT_FOLDER_CHANGED', 'That folder is no longer shared from this computer.');
  const segments = String(relativePath || '').split('/');
  if (!segments.length || segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.') || s.includes('\\'))) {
    throw storageError('IMPORT_NOT_FOUND', 'File not found in the shared folder.');
  }
  if (!IMPORT_EXTENSIONS.includes(path.extname(segments[segments.length - 1]).toLowerCase())) {
    throw storageError('IMPORT_NOT_FOUND', 'File not found in the shared folder.');
  }
  let root;
  let real;
  try {
    root = fs.realpathSync(folder);
    real = fs.realpathSync(path.join(folder, ...segments));
  } catch { throw storageError('IMPORT_NOT_FOUND', 'File not found in the shared folder.'); }
  if (!real.startsWith(root + path.sep)) throw storageError('IMPORT_NOT_FOUND', 'File not found in the shared folder.');
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw storageError('IMPORT_NOT_FOUND', 'File not found in the shared folder.');
  return { source: real, stat };
}

// Copies a file from an allowed folder into this runner's storage under the
// key the server chose, and reports its size and checksum.
async function importCopy(payload = {}) {
  const { source, stat } = resolveImportSource(payload.folderId, payload.folderName, payload.relativePath);
  const maxBytes = Number(payload.maxBytes) || 0;
  if (stat.size <= 0 || stat.size > maxBytes) throw storageError('IMPORT_TOO_LARGE', 'That file is larger than the server accepts for input files.');
  const target = resolveKey(payload.key, { create: true });
  if (fs.existsSync(target)) throw storageError('STORAGE_OBJECT_EXISTS', 'Durable storage object already exists.');
  const partial = `${target}.import-${crypto.randomBytes(6).toString('hex')}`;
  const hash = crypto.createHash('sha256');
  let copied = 0;
  try {
    await new Promise((resolve, reject) => {
      const input = fs.createReadStream(source);
      const out = fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 });
      input.on('data', (chunk) => { hash.update(chunk); copied += chunk.length; });
      input.on('error', reject);
      out.on('error', reject);
      out.on('finish', resolve);
      input.pipe(out);
    });
    const after = fs.statSync(source);
    if (copied !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw storageError('IMPORT_SOURCE_CHANGED', 'The file changed while it was copied. Try again once it is complete.');
    }
    fs.renameSync(partial, target);
  } finally {
    try { fs.unlinkSync(partial); } catch { /* already moved */ }
  }
  return { key: payload.key, sizeBytes: copied, checksumSha256: hash.digest('hex'), name: path.basename(source) };
}

function allowFolder(dir) {
  const config = readConfig();
  if (!config) fail('Connect this computer first: pair --server <address>', 'NOT_PAIRED');
  let real;
  try { real = fs.realpathSync(path.resolve(String(dir || ''))); } catch { fail('That folder does not exist.', 'FOLDER_NOT_FOUND'); }
  if (!fs.statSync(real).isDirectory()) fail('That is not a folder.', 'FOLDER_NOT_FOUND');
  if (real === path.parse(real).root || real === fs.realpathSync(os.homedir()) || real.startsWith(HOME) || HOME.startsWith(real)) {
    fail('Choose a specific data folder, not your home folder, a drive root or the runner folder.', 'FOLDER_TOO_BROAD');
  }
  const folders = (Array.isArray(config.importFolders) ? config.importFolders : []).filter((f) => f !== real);
  if (folders.some((f) => path.basename(f) === path.basename(real))) fail('Another shared folder has the same name. Rename one of them first.', 'FOLDER_NAME_TAKEN');
  writeConfig({ ...config, importFolders: [...folders, real] });
  log(`The app can now import files from ${real}.`);
}

// The owner may let their own R console code run on this computer without
// write confinement where the computer cannot confine it (Windows, macOS).
// Agent-written R is never run unconfined.
function unconfinedRAllowed() {
  return readConfig()?.allowUnconfinedR === true;
}

function setUnconfinedR(allowed) {
  const config = readConfig();
  if (!config) fail('Connect this computer first: pair --server <address>', 'NOT_PAIRED');
  writeConfig({ ...config, allowUnconfinedR: allowed === true });
  log(allowed
    ? 'R you write in the app\'s R console can now run on this computer with your account\'s access. Agent-written R still needs confinement.'
    : 'R console code now runs on this computer only where its writes can be confined.');
}

function forgetFolder(dir) {
  const config = readConfig();
  if (!config) fail('Connect this computer first: pair --server <address>', 'NOT_PAIRED');
  let real = path.resolve(String(dir || ''));
  try { real = fs.realpathSync(real); } catch { /* removed folder */ }
  writeConfig({ ...config, importFolders: (config.importFolders || []).filter((f) => f !== real) });
  log(`The app can no longer import files from ${real}.`);
}

// ── Local R service ──────────────────────────────────────────────────────
function findRBackend(args) {
  const candidates = [
    args['r-backend'],
    process.env.CAIRN_R_BACKEND,
    path.join(__dirname, 'r-backend'),
    path.join(__dirname, '..', 'r-backend'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'run.R')) && fs.existsSync(path.join(dir, 'plumber.R'))) return path.resolve(dir);
  }
  return fail('Could not find the R service files (r-backend). Pass --r-backend <folder>.');
}

// Compare "4.5.1"-style versions numerically.
function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// The R installer for Windows does not put Rscript on PATH, so look in the
// folders it installs to and take the newest version.
function findWindowsRscript(env = process.env, exists = fs.existsSync, list = (dir) => fs.readdirSync(dir)) {
  const roots = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)'],
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean).map((root) => path.win32.join(root, 'R'));
  const found = [];
  for (const root of [...new Set(roots)]) {
    let names = [];
    try { names = list(root); } catch { continue; }
    for (const name of names) {
      const match = /^R-(\d+\.\d+\.\d+)$/.exec(name);
      if (!match) continue;
      for (const sub of [['bin', 'x64'], ['bin']]) {
        const candidate = path.win32.join(root, name, ...sub, 'Rscript.exe');
        if (exists(candidate)) { found.push({ version: match[1], path: candidate }); break; }
      }
    }
  }
  found.sort((a, b) => compareVersions(b.version, a.version));
  return found[0] ? found[0].path : null;
}

function rscriptPath() {
  if (process.env.RSCRIPT_PATH) return process.env.RSCRIPT_PATH;
  if (process.platform === 'win32') return findWindowsRscript() || 'Rscript';
  return 'Rscript';
}

function detectRVersion() {
  try {
    return execFileSync(rscriptPath(), ['-e', "cat(R.version$major, R.version$minor, sep='.')"], { encoding: 'utf8', timeout: 30000 }).trim();
  } catch {
    return fail('R was not found. Install R 4.5 or set RSCRIPT_PATH to Rscript.', 'R_NOT_FOUND');
  }
}

// R's web server only accepts ports up to 49151, but a port picked by the
// system is always above that on Windows and often on Linux. So ask for random
// ports in the accepted range until one is free.
async function freePort() {
  const free = (port) => new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = crypto.randomInt(20000, 49152);
    if (await free(port)) return port;
  }
  throw Object.assign(new Error('No free local port was found for R.'), { code: 'R_START_FAILED' });
}

// Names that look like credentials never reach R.
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE|SESSION|COOKIE|AUTH)/i;

function rChildEnv(config, port, analysisRoot, { platform = process.platform, source = process.env } = {}) {
  const env = {};
  if (platform === 'win32') {
    // R and its DLLs on Windows read many system variables (ProgramData,
    // SystemDrive, PROCESSOR_*, NUMBER_OF_PROCESSORS, ...); with only a
    // short list R can crash at start (exit 0xC0000005). Pass the account's
    // environment through, minus credentials and this app's own settings.
    for (const [name, value] of Object.entries(source)) {
      if (value === undefined || SECRET_ENV.test(name) || /^(CAIRN_|ELECTRON_|NODE_|npm_)/i.test(name)) continue;
      env[name] = value;
    }
  } else {
    for (const name of ['PATH', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USER', 'LOGNAME', 'R_HOME', 'R_USER', 'R_LIBS', 'R_LIBS_USER',
      'R_LIBS_SITE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ']) {
      if (source[name] !== undefined) env[name] = source[name];
    }
  }
  const total = os.totalmem();
  Object.assign(env, {
    API_TOKEN: config.rApiToken,
    PLUMBER_PORT: String(port),
    STORAGE_ROOT: storageRoot(),
    ANALYSIS_ROOT: analysisRoot,
    NODE_ENV: 'production',
    CAIRN_RUNTIME_LOCAL_INSTALL: '1',
    // Saved versions are kept in compressed pieces, which need R's plain bytes.
    CAIRN_COMPRESS_SAVED_VERSIONS: pieces ? '0' : '1',
    R_MAX_ACTIVE_SESSION_BYTES_PER_SESSION: String(Math.max(GIB, Math.floor(total * 0.4))),
    R_MAX_ACTIVE_SESSION_BYTES_PER_USER: String(Math.max(2 * GIB, Math.floor(total * 0.5))),
    R_MAX_ACTIVE_SESSION_BYTES: String(Math.max(4 * GIB, Math.floor(total * 0.6))),
    R_MAX_PUBLIC_OBJECT_BYTES: String(Math.max(512 * 1024 ** 2, Math.floor(total * 0.4))),
  });
  return env;
}

// ── Confining the long-running analysis R ────────────────────────────────
// On Linux the analysis R service runs under confine.py too: it can write only
// the runner's storage folder and its own service folder, read only system
// folders, R and its libraries, the runner's R scripts and that storage, listen
// only on its own port and open no outbound connections. In particular it
// cannot read the account's SSH keys, cloud logins or this runner's token file.
// CAIRN_RUNNER_CONFINE_R=0 turns this off; =require refuses to start without it.
function rServiceConfinement(rBackend) {
  const setting = process.env.CAIRN_RUNNER_CONFINE_R || 'auto';
  if (setting === '0') return { confined: false, reason: 'confinement is turned off (CAIRN_RUNNER_CONFINE_R=0).' };
  const conf = confinement(rBackend);
  if (!conf.confined && setting === 'require') {
    throw Object.assign(new Error(`Analysis R cannot be confined here: ${conf.reason}`), { code: 'R_CONFINEMENT_REQUIRED' });
  }
  return conf;
}

function confinedRServiceCommand(conf, rBackend, port, baseEnv) {
  const serviceDir = path.join(HOME, 'r-service');
  const home = path.join(serviceDir, 'home');
  const tmp = path.join(serviceDir, 'tmp');
  for (const dir of [storageRoot(), home, tmp]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { ...baseEnv, HOME: home, R_USER: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp,
    XDG_CACHE_HOME: path.join(home, '.cache'), R_HISTFILE: path.join(tmp, '.Rhistory'), CAIRN_ORIGINAL_HOME: os.homedir() };
  const command = [conf.helper, '--write', storageRoot(), '--write', serviceDir, '--confine-reads',
    '--read', path.dirname(rBackend), '--bind-port', String(port), '--', rscriptPath(), path.join(rBackend, 'run.R')];
  return { command, env };
}

// Exit codes R gives when it crashes, in words.
function describeRExit(code, signal) {
  if (signal) return `stopped by signal ${signal}`;
  const unsigned = Number(code) >>> 0;
  const windows = {
    0xC0000005: 'it crashed with an access violation; often a broken or mismatched R package DLL, or a missing system setting',
    0xC0000135: 'a DLL it needs was not found',
    0xC0000409: 'it crashed (stack buffer overrun)',
    0xC00000FD: 'it crashed (stack overflow)',
  };
  if (windows[unsigned]) return `exit 0x${unsigned.toString(16).toUpperCase()}: ${windows[unsigned]}`;
  return `exit ${code}`;
}

// On Windows Rscript.exe is a launcher that starts the real R through cmd.exe,
// so stopping only the launcher leaves R running.
function stopTree(child, signal) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    const result = require('child_process').spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    if (result.status === 0) return;
  }
  child.kill(signal);
}

function lastLines(text, count) {
  return String(text || '').split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean).slice(-count).join('\n');
}

function startR(config, rBackend) {
  let child = null;
  let port = null;
  let stopping = false;
  let restarts = 0;
  let outputTail = '';
  let lastExit = null;

  async function launch() {
    port = await freePort();
    // R keeps its working files (vault, sessions) here, never beside the
    // installed scripts.
    const analysisRoot = path.join(HOME, 'r-service');
    fs.mkdirSync(analysisRoot, { recursive: true, mode: 0o700 });
    const env = rChildEnv(config, port, analysisRoot);
    const confined = rServiceConfinement(rBackend);
    if (confined.confined) {
      const { command, env: confinedEnv } = confinedRServiceCommand(confined, rBackend, port, env);
      child = spawn(pythonPath(), command, { stdio: ['ignore', 'pipe', 'pipe'], env: confinedEnv });
    } else {
      child = spawn(rscriptPath(), [path.join(rBackend, 'run.R')], { stdio: ['ignore', 'pipe', 'pipe'], env });
    }
    if (!launch.reported) {
      launch.reported = true;
      log(confined.confined
        ? 'Analysis R is confined to the runner storage folder (no other files, no outbound network).'
        : `Analysis R runs with this account's full access: ${confined.reason}`);
      emit('r-confinement', { confined: Boolean(confined.confined), reason: confined.reason || null });
    }
    // R prints its banner before Plumber is listening, so readiness comes
    // only from an authenticated /health probe.
    // The last R output is kept so a crash can say why.
    outputTail = '';
    const onText = (chunk) => {
      const text = chunk.toString();
      outputTail = (outputTail + text).slice(-4000);
      if (process.env.CAIRN_RUNNER_VERBOSE === '1') process.stdout.write(`[R] ${text}`);
    };
    child.stdout.on('data', onText);
    child.stderr.on('data', onText);
    child.on('exit', (code, signal) => {
      if (stopping) return;
      restarts += 1;
      lastExit = { reason: describeRExit(code, signal), output: lastLines(outputTail, 12) };
      const delay = Math.min(30000, 1000 * 2 ** Math.min(restarts, 5));
      log(`R stopped (${lastExit.reason}). Restarting in ${Math.round(delay / 1000)}s.`);
      if (lastExit.output) log(`R's last output:\n${lastExit.output}`);
      emit('r-restarting', { exitCode: code, reason: lastExit.reason, output: lastExit.output });
      setTimeout(() => { if (!stopping) launch().catch(() => {}); }, delay);
    });
  }

  return {
    async start() {
      await launch();
      const until = Date.now() + 180000;
      while (Date.now() < until) {
        if (await this.healthy()) { restarts = 0; return; }
        // R that dies three times before answering will not start by itself.
        if (restarts >= 3 && lastExit) {
          stopping = true;
          throw Object.assign(new Error(`R stopped while starting (${lastExit.reason}).${lastExit.output ? ` Its last output: ${lastExit.output}` : ''}`),
            { code: 'R_START_CRASHED' });
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw Object.assign(new Error(`R did not start within 3 minutes.${outputTail ? ` Its last output: ${lastLines(outputTail, 12)}` : ''}`),
        { code: 'R_START_TIMEOUT' });
    },
    healthy() {
      return new Promise((resolve) => {
        if (!port) return resolve(false);
        const req = http.get({
          host: '127.0.0.1', port, path: '/health', timeout: 5000,
          headers: { Accept: 'application/json', 'X-API-Token': config.rApiToken },
        }, (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
      });
    },
    port: () => port,
    rBackend,
    stop() {
      stopping = true;
      stopTree(child);
    },
  };
}

function relayToR(config, rPort, payload) {
  return new Promise((resolve, reject) => {
    const method = payload.method === 'POST' ? 'POST' : 'GET';
    const target = String(payload.path || '/');
    if (!target.startsWith('/') || target.startsWith('//')) {
      reject(storageError('INVALID_R_REQUEST', 'Invalid R request path.'));
      return;
    }
    const headers = { Accept: 'application/json', 'X-API-Token': config.rApiToken };
    if (typeof payload.headers?.['X-Object-ID'] === 'string') headers['X-Object-ID'] = payload.headers['X-Object-ID'];
    let bodyBytes = null;
    if (method === 'POST' && typeof payload.bodyText === 'string') {
      bodyBytes = Buffer.from(payload.bodyText, 'utf8');
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = bodyBytes.length;
    }
    const limit = Math.min(Number(payload.maxResponseBytes) || 1024 * 1024, 16 * 1024 * 1024);
    const req = http.request({ host: '127.0.0.1', port: rPort, method, path: target, headers }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          req.destroy();
          reject(storageError('R_RESPONSE_TOO_LARGE', 'R response exceeded its safe limit.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode, bodyText: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => reject(storageError('R_UNREACHABLE', 'R response failed.')));
    });
    req.setTimeout(Math.max(1000, Number(payload.timeoutMs) || 60000), () => {
      req.destroy();
      reject(storageError('R_TIMEOUT', 'R did not respond before the timeout.'));
    });
    req.on('error', (error) => reject(error.code === 'R_RESPONSE_TOO_LARGE' || error.code === 'R_TIMEOUT'
      ? error : storageError('R_UNREACHABLE', 'R is unreachable.')));
    if (bodyBytes) req.write(bodyBytes);
    req.end();
  });
}

// Sends a file R wrote here to the server, which asked for it by task: result
// files such as marker tables and figures, or a saved version the owner chose
// to copy to the server.
async function uploadFile(config, taskId, payload) {
  // A version saved whole (by an older runner) is packed first when the server
  // takes pieces, so it is sent in pieces and shares them with the project.
  if (payload.pieces === true && isCheckpointKey(payload.key) && !packedVersion(payload.key)) await packVersion(payload.key);
  const packed = packedVersion(payload.key);
  if (packed && payload.pieces === true) return uploadPieces(config, taskId, payload, packed);
  if (packed) throw storageError('UPLOAD_UNSUPPORTED', 'This server is too old to receive that saved version.');
  const { target, stat } = statFile(payload.key);
  const maxBytes = Number(payload.maxBytes) || 0;
  if (stat.size <= 0 || stat.size > maxBytes) throw storageError('UPLOAD_TOO_LARGE', 'File exceeds the upload limit.');
  const route = `/files/upload?taskId=${encodeURIComponent(taskId)}&key=${encodeURIComponent(payload.key)}`;
  const response = await fetch(`${config.server}/api/runner/v1${route}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${config.runnerToken}`,
      'X-Runner-Agent-Version': AGENT_VERSION,
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(stat.size),
    },
    body: fs.createReadStream(target),
    duplex: 'half',
    // Saved versions copied to the server can take longer than result files.
    signal: AbortSignal.timeout(Math.min(Math.max(Number(payload.timeoutMs) || 0, 30 * 60 * 1000), 2 * 60 * 60 * 1000)),
  });
  if (!response.ok) throw storageError('UPLOAD_FAILED', `The server refused the file (HTTP ${response.status}).`);
  return inspectFile(payload.key);
}

// Sends a saved version's list of pieces, then only the pieces the server
// lacks, a few megabytes at a time. Asking again after a failure returns what
// is still missing, so an interrupted copy continues instead of starting over.
const PIECE_BATCH_BYTES = 4 * 1024 * 1024;
async function uploadPieces(config, taskId, payload, { list, folder }) {
  const route = `/files/pieces?taskId=${encodeURIComponent(taskId)}&key=${encodeURIComponent(payload.key)}`;
  const refused = (response) => Object.assign(storageError('UPLOAD_FAILED', `The server refused the file (HTTP ${response.status}).`),
    { final: response.status < 500 && response.status !== 409 && response.status !== 429 });
  const send = async (batch) => {
    const response = await fetch(`${config.server}/api/runner/v1${route}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${config.runnerToken}`, 'X-Runner-Agent-Version': AGENT_VERSION, 'Content-Type': 'application/octet-stream' },
      body: Buffer.concat(batch),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    if (!response.ok) throw refused(response);
  };
  let sentBytes = 0;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await api(config, 'POST', route, { body: list, timeoutMs: 10 * 60 * 1000 });
      if (!response.ok) throw refused(response);
      const { missing } = await response.json();
      const own = new Set(list.pieces.map(([hash]) => hash));
      let batch = [];
      let size = 0;
      for (const hash of missing) {
        if (!own.has(hash)) throw storageError('UPLOAD_FAILED', 'The server asked for something else.');
        const bytes = await fs.promises.readFile(pieces.piecePath(folder, hash));
        const head = Buffer.alloc(36);
        head.write(hash, 0, 'hex');
        head.writeUInt32BE(bytes.length, 32);
        if (batch.length && size + bytes.length > PIECE_BATCH_BYTES) { await send(batch); batch = []; size = 0; }
        batch.push(head, bytes);
        size += bytes.length;
        sentBytes += bytes.length;
      }
      if (batch.length) await send(batch);
      return { key: payload.key, sizeBytes: list.sizeBytes, checksumSha256: list.checksumSha256, sentBytes };
    } catch (error) {
      if (attempt >= 5 || error.final || error.code === 'ENOENT') throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

// Runs one approved method or workflow step in a fresh R process, separate
// from the long-running analysis R. The script comes from the app's reviewed
// method library (the server checks its digest before sending it); it reads a
// private copy of the checkpoint and may write only its declared outputs, which
// are then filed in this computer's storage for the server to collect.
const SANDBOX_MAX_OUTPUT_BYTES = 200 * 1024 * 1024;
const SANDBOX_MAX_RUNTIME_MS = 6 * 60 * 60 * 1000;

// The same R environment as the analysis R (so the same packages load), with
// a private temp folder and without the analysis R's API token. A confined
// run also gets a private home inside its scratch folder.
function sandboxEnv(workDir, { confined = false } = {}) {
  const env = {};
  // Without PROCESSOR_ARCHITECTURE, R on Windows crashes as it exits once
  // packages such as ggplot2 or Seurat are loaded.
  for (const name of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PROCESSOR_ARCHITECTURE',
    'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'R_HOME', 'R_USER', 'R_LIBS', 'R_LIBS_USER', 'R_LIBS_SITE',
    'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  const tmp = path.join(workDir, 'tmp');
  Object.assign(env, { TMPDIR: tmp, TEMP: tmp, TMP: tmp, CAIRN_RUNTIME_LOCAL_INSTALL: '1' });
  if (confined) {
    const home = path.join(workDir, 'home');
    // The user's own home is kept aside only so the confinement helper can
    // find their personal R package library; the job itself cannot read it.
    Object.assign(env, { HOME: home, R_USER: home, XDG_CACHE_HOME: path.join(home, '.cache'), R_HISTFILE: path.join(tmp, '.Rhistory'),
      CAIRN_ORIGINAL_HOME: os.homedir() });
  }
  return env;
}

// ── Scratch folders and write confinement ────────────────────────────────
// Every sandbox run works in a folder the runner creates under
// <runner home>/scratch and deletes afterwards. Free-form (agent-written) R
// runs under r-backend/confine.py, which uses Linux Landlock so the kernel
// refuses any write outside that run's output, tmp and home folders, for the
// R process and everything it starts, until it exits. Inputs are staged in a
// folder outside those, so they are read-only too, and are checksummed again
// after the run. Where confinement cannot be verified, free-form R is refused.
function scratchRoot() {
  const root = path.join(HOME, 'scratch');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
}

function makeScratch(jobLabel) {
  const safe = String(jobLabel || 'run').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'run';
  const dir = fs.mkdtempSync(path.join(scratchRoot(), `${safe}-`));
  for (const sub of ['input', 'input/files', 'output', 'tmp', 'home']) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 });
  return dir;
}

function pythonPath() {
  return process.env.CAIRN_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

const confinementByBackend = new Map();
function confinement(rBackend) {
  if (confinementByBackend.has(rBackend)) return confinementByBackend.get(rBackend);
  let confinementCache;
  const helper = path.join(rBackend, 'confine.py');
  if (process.platform !== 'linux') {
    confinementCache = { confined: false, reason: 'Write confinement for custom R needs Linux (Landlock) on this computer.' };
  } else if (!fs.existsSync(helper)) {
    confinementCache = { confined: false, reason: 'The confinement helper is missing from this runner.' };
  } else {
    const probeDir = fs.mkdtempSync(path.join(scratchRoot(), 'probe-'));
    try {
      const result = require('child_process').spawnSync(pythonPath(), [helper, '--probe', probeDir], { encoding: 'utf8', timeout: 30000 });
      let parsed = null;
      try { parsed = JSON.parse(String(result.stdout || '').trim().split('\n').pop()); } catch { parsed = null; }
      if (result.error) confinementCache = { confined: false, reason: 'Python 3 is needed on this computer to confine agent-written R.' };
      else if (result.status === 0 && parsed && parsed.confined === true && parsed.reads === true) confinementCache = { ...parsed, helper };
      else confinementCache = { confined: false, reason: (parsed && parsed.reason) || 'The confinement self-test failed on this computer.' };
    } finally {
      fs.rmSync(probeDir, { recursive: true, force: true });
    }
  }
  confinementByBackend.set(rBackend, confinementCache);
  return confinementCache;
}

function runConfinedRscript(conf, workDir, args, { env, timeoutMs }) {
  const writable = ['output', 'tmp', 'home'].map((sub) => path.join(workDir, sub));
  // Reads are confined too: system folders, R and its libraries, this run's
  // folder and the runner's R scripts. Nothing else of this computer.
  const command = [conf.helper, ...writable.flatMap((dir) => ['--write', dir]), '--confine-reads',
    '--read', workDir, '--read', path.dirname(conf.helper), '--', rscriptPath(), ...args];
  return runProcess(pythonPath(), command, { cwd: path.join(workDir, 'output'), env, timeoutMs });
}

function runRscript(args, { cwd, env, timeoutMs }) {
  return runProcess(rscriptPath(), args, { cwd, env, timeoutMs });
}

function runProcess(executable, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let output = '';
    const keep = (chunk) => { output = (output + chunk.toString()).slice(-16000); };
    const child = spawn(executable, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; stopTree(child, 'SIGKILL'); }, timeoutMs);
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: -1, output: `${output}\n${error.message}`, timedOut: false }); });
    child.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, output, timedOut: timedOut || signal === 'SIGKILL' }); });
  });
}

function scriptFailureExplanation(output) {
  if (/there is no package called|package .* is not available/i.test(output)) return 'A package this method needs is not installed on this computer.';
  if (/could not find function|object .* not found/i.test(output)) return 'The R script referenced an object or function that is not available.';
  return 'The R script stopped with an error. Check input names, columns, and function arguments.';
}

async function runSandbox(rBackend, payload) {
  if (payload.freeForm === true) return runFreeFormSandbox(rBackend, payload);
  const outputs = payload.workflowOutputs && typeof payload.workflowOutputs === 'object' ? Object.values(payload.workflowOutputs) : [];
  const names = outputs.map((output) => String(output && output.name || ''));
  if (typeof payload.script !== 'string' || !payload.script || names.length < 1 || names.length > 8
      || names.some((name) => !/^[a-z][a-z0-9-]{1,39}\.(rds|json|png)$/.test(name))
      || (payload.inputs !== undefined && (!Array.isArray(payload.inputs) || payload.inputs.length > 15))) {
    throw storageError('SANDBOX_REQUEST_INVALID', 'The method request is malformed.');
  }
  if (storedSize(payload.checkpointStorageKey) !== Number(payload.checkpointSizeBytes)) throw storageError('STORAGE_SIZE_MISMATCH', 'The checkpoint on this computer does not match its record.');
  resolveKey(payload.outputStorageKey, { create: true });
  const workDir = makeScratch('method');
  try {
    const staged = path.join(workDir, 'input', 'checkpoint.rds');
    await copyStored(payload.checkpointStorageKey, staged);
    const copied = (await inspectPath(staged)).checksumSha256;
    if (copied !== String(payload.checkpointChecksumSha256 || '').toLowerCase()) {
      throw storageError('STORAGE_CHECKSUM_MISMATCH', 'The checkpoint on this computer does not match its record.');
    }
    // Earlier workflow steps' outputs, staged read-only like free-form inputs.
    const inputs = await stageInputs(workDir, payload.inputs || [], async () => {});
    fs.writeFileSync(path.join(workDir, 'input', 'analysis.R'), payload.script);
    fs.writeFileSync(path.join(workDir, 'input', 'input-manifest.json'), JSON.stringify(inputs.manifest));
    const timeoutMs = Math.min(Math.max(Number(payload.timeoutMs) || 0, 60000), SANDBOX_MAX_RUNTIME_MS);
    // Reviewed methods are confined too where the computer supports it.
    const conf = confinement(rBackend);
    const runnerArgs = [path.join(rBackend, 'expert-runner.R'), workDir];
    const run = conf.confined
      ? await runConfinedRscript(conf, workDir, runnerArgs, { env: sandboxEnv(workDir, { confined: true }), timeoutMs })
      : await runRscript(runnerArgs, { cwd: workDir, env: sandboxEnv(workDir), timeoutMs });
    const consoleTail = run.output.slice(-4000);
    if (run.timedOut) throw Object.assign(storageError('EXPERT_R_TIMEOUT', 'The method ran longer than its time limit.'), { consoleTail });
    if (run.code !== 0) throw Object.assign(storageError('EXPERT_R_SCRIPT_FAILED', scriptFailureExplanation(run.output)), { consoleTail });
    const outputDir = path.join(workDir, 'output');
    const produced = fs.readdirSync(outputDir).sort();
    if (produced.length !== names.length || names.some((name) => !produced.includes(name))) {
      throw Object.assign(storageError('EXPERT_R_RESULT_INVALID', 'The method did not produce exactly its declared outputs.'), { consoleTail });
    }
    let total = 0;
    const workflowFiles = [];
    for (const name of names) {
      const source = path.join(outputDir, name);
      const stat = fs.lstatSync(source);
      if (!stat.isFile()) throw storageError('EXPERT_R_RESULT_INVALID', 'A method output is not a regular file.');
      total += stat.size;
      if (total > SANDBOX_MAX_OUTPUT_BYTES) throw storageError('EXPERT_R_RESULT_INVALID', 'The method outputs exceed the size limit.');
      const storageKey = `${payload.outputStorageKey}-${name}`;
      const target = resolveKey(storageKey, { create: true });
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      const inspected = await inspectFile(storageKey);
      workflowFiles.push({ name, storageKey, sizeBytes: inspected.sizeBytes, checksumSha256: inspected.checksumSha256 });
    }
    return { workflowFiles, consoleTail };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

// Free-form R written by an agent: staged inputs (checkpoint plus up to 15
// files), confined writes, every output file collected into one archive in
// this computer's storage for the server to fetch and check.
const FREE_FORM_MAX_FILES = 50;
const FREE_FORM_INPUT = /^(eri|art)_[0-9a-f]{24}$/;

// Copies each declared input into the run's input/files folder, checks its
// checksum, makes it read-only and returns the manifest expert-runner.R reads.
// `onStaged` sees each staged file (free-form runs re-check them afterwards).
async function stageInputs(workDir, inputs, onStaged) {
  const manifest = [];
  for (const input of inputs) {
    const ext = path.extname(String(input && input.name || '')).toLowerCase();
    if (!input || !FREE_FORM_INPUT.test(String(input.id)) || !['.csv', '.tsv', '.txt', '.json', '.rds'].includes(ext)
        || manifest.some((item) => item.id === input.id)) {
      throw storageError('SANDBOX_REQUEST_INVALID', 'An R input is malformed.');
    }
    if (storedSize(input.storageKey) !== Number(input.sizeBytes)) throw storageError('STORAGE_SIZE_MISMATCH', 'An input on this computer does not match its record.');
    const filename = `${input.id}${ext}`;
    const target = path.join(workDir, 'input', 'files', filename);
    await copyStored(input.storageKey, target);
    const copied = (await inspectPath(target)).checksumSha256;
    if (copied !== String(input.checksumSha256 || '').toLowerCase()) {
      throw storageError('STORAGE_CHECKSUM_MISMATCH', 'An input on this computer does not match its record.');
    }
    fs.chmodSync(target, 0o444);
    await onStaged(target, copied);
    manifest.push({ id: input.id, name: String(input.name), filename, sizeBytes: Number(input.sizeBytes), checksumSha256: input.checksumSha256 });
  }
  return { manifest };
}

async function runFreeFormSandbox(rBackend, payload) {
  const conf = confinement(rBackend);
  const unconfined = !conf.confined && payload.personAuthored === true && unconfinedRAllowed();
  if (!conf.confined && !unconfined) {
    throw storageError('CONFINEMENT_UNAVAILABLE', payload.personAuthored === true
      ? `Your R was not run: ${conf.reason} To run your own R console code here anyway, run "cairn-runner allow-unconfined-r" on this computer.`
      : `Agent-written R was not run: ${conf.reason} Writes could not be confined to the run's scratch folder.`);
  }
  if (typeof payload.script !== 'string' || !payload.script || !Array.isArray(payload.inputs) || payload.inputs.length > 15) {
    throw storageError('SANDBOX_REQUEST_INVALID', 'The R request is malformed.');
  }
  if (storedSize(payload.checkpointStorageKey) !== Number(payload.checkpointSizeBytes)) throw storageError('STORAGE_SIZE_MISMATCH', 'The checkpoint on this computer does not match its record.');
  resolveKey(payload.outputStorageKey, { create: true });
  const workDir = makeScratch(payload.jobId);
  try {
    const staged = [];
    const stage = async (key, target, expected) => {
      await copyStored(key, target);
      const copied = (await inspectPath(target)).checksumSha256;
      if (copied !== String(expected || '').toLowerCase()) {
        throw storageError('STORAGE_CHECKSUM_MISMATCH', 'An input on this computer does not match its record.');
      }
      fs.chmodSync(target, 0o444);
      staged.push({ target, checksumSha256: copied });
    };
    await stage(payload.checkpointStorageKey, path.join(workDir, 'input', 'checkpoint.rds'), payload.checkpointChecksumSha256);
    const { manifest } = await stageInputs(workDir, payload.inputs,
      async (target, checksumSha256) => { staged.push({ target, checksumSha256 }); });
    fs.writeFileSync(path.join(workDir, 'input', 'analysis.R'), payload.script);
    fs.writeFileSync(path.join(workDir, 'input', 'input-manifest.json'), JSON.stringify(manifest));
    const timeoutMs = Math.min(Math.max(Number(payload.timeoutMs) || 0, 60000), SANDBOX_MAX_RUNTIME_MS);
    const runnerArgs = [path.join(rBackend, 'expert-runner.R'), workDir];
    // Unconfined, R still works in its scratch folder with read-only inputs,
    // which are checked again below.
    const run = unconfined
      ? await runRscript(runnerArgs, { cwd: workDir, env: sandboxEnv(workDir), timeoutMs })
      : await runConfinedRscript(conf, workDir, runnerArgs, { env: sandboxEnv(workDir, { confined: true }), timeoutMs });
    const consoleTail = run.output.slice(-4000);
    if (run.code === 78) throw Object.assign(storageError('CONFINEMENT_UNAVAILABLE', 'Write confinement could not be applied, so the R script was not run.'), { consoleTail });
    if (run.timedOut) throw Object.assign(storageError('EXPERT_R_TIMEOUT', 'The R script ran longer than its time limit.'), { consoleTail });
    if (run.code !== 0) throw Object.assign(storageError('EXPERT_R_SCRIPT_FAILED', scriptFailureExplanation(run.output)), { consoleTail });
    // The kernel kept the inputs read-only; confirm nothing changed anyway.
    for (const item of staged) {
      if ((await inspectPath(item.target)).checksumSha256 !== item.checksumSha256) {
        throw Object.assign(storageError('INPUT_MODIFIED', 'An input changed during the run, so its results were discarded.'), { consoleTail });
      }
    }
    const outputDir = path.join(workDir, 'output');
    const files = [];
    let total = 0;
    const walk = async (dir, prefix) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { await walk(full, relative); continue; }
        if (!entry.isFile() || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,159}$/.test(relative)) {
          throw Object.assign(storageError('EXPERT_R_RESULT_INVALID', `Output "${relative}" is not a regular file with a plain name.`), { consoleTail });
        }
        const stat = fs.statSync(full);
        total += stat.size;
        if (files.length >= FREE_FORM_MAX_FILES || total > SANDBOX_MAX_OUTPUT_BYTES) {
          throw Object.assign(storageError('EXPERT_R_RESULT_INVALID', 'The outputs exceed 50 files or 200 MB.'), { consoleTail });
        }
        files.push({ name: relative, sizeBytes: stat.size, checksumSha256: (await inspectPath(full)).checksumSha256 });
      }
    };
    await walk(outputDir, '');
    const bundleKey = `${payload.outputStorageKey}-upload`;
    const bundle = resolveKey(bundleKey, { create: true });
    fs.rmSync(bundle, { force: true });
    const tar = require('child_process').spawnSync('tar', ['-czf', bundle, '-C', outputDir, '.'], { encoding: 'utf8', timeout: 300000 });
    if (tar.status !== 0) throw Object.assign(storageError('EXPERT_R_RESULT_INVALID', 'The outputs could not be archived.'), { consoleTail });
    const inspected = await inspectFile(bundleKey);
    return { bundle: inspected, files, outputBytes: total, consoleTail,
      confinement: unconfined ? { mechanism: 'none', allowedBy: 'owner' } : { mechanism: 'landlock', abi: conf.abi } };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function inspectPath(target) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(target).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject);
  });
  return { checksumSha256: hash.digest('hex') };
}

async function handleTask(config, r, task) {
  const payload = task.payload || {};
  switch (task.kind) {
    case 'r.http':
      await syncFromServer(config, payload.sync);
      if (!(await r.healthy())) throw storageError('R_UNREACHABLE', 'R is not running on this computer.');
      return relayToR(config, r.port(), payload);
    case 'storage.inspect':
      return inspectFile(payload.key, { pack: payload.pack === true });
    case 'storage.remove':
      return removeFile(payload.key);
    case 'storage.read':
      return readSmallFile(payload.key, payload.maxBytes);
    case 'storage.readRange':
      return readFileRange(payload.key, payload.offset, payload.length);
    case 'storage.upload':
      return uploadFile(config, task.id, payload);
    case 'storage.fetch': {
      // A saved version another of the owner's computers wrote, relayed
      // through the server. Kept here after the server drops its copy.
      const key = String(payload.key || '');
      const sizeBytes = Number(payload.sizeBytes);
      if (!isCheckpointKey(key) || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
        throw storageError('FETCH_INVALID', 'That saved version cannot be fetched.');
      }
      await syncFromServer(config, [{ key, sizeBytes }]);
      return inspectFile(key);
    }
    case 'imports.list':
      return listImportFiles(payload);
    case 'imports.copy':
      return importCopy(payload);
    case 'sandbox.run':
      // Inputs kept on the server (uploaded files, results and saved versions
      // copied there) are fetched first; checkpoints made here are already here.
      if (Array.isArray(payload.sync) && payload.sync.length) await syncFromServer(config, payload.sync);
      return runSandbox(r.rBackend, payload);
    default:
      throw storageError('UNSUPPORTED_TASK', 'This runner does not support that task.');
  }
}

async function postResult(config, taskId, result) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const response = await api(config, 'POST', `/tasks/${encodeURIComponent(taskId)}/result`, { body: result, timeoutMs: 120000 });
      if (response.ok || response.status === 404) return;
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
  }
}

async function start(args) {
  const config = readConfig();
  if (!config || !config.runnerToken) fail('This computer is not connected yet. Run: pair --server <address>', 'NOT_PAIRED');
  const rBackend = findRBackend(args);
  config.rVersion = detectRVersion();
  const who = await api(config, 'GET', '/whoami').catch(() => null);
  if (!who) fail(`Cannot reach ${config.server}.`, 'SERVER_UNREACHABLE');
  if (who.status === 401) fail('This runner was disconnected in the app. Run pair again.', 'RUNNER_REVOKED');
  // A computer connected before computers had a key gets one now. Not needed to run.
  await api(config, 'POST', '/computer-key', { body: { computerKey: computerKey(config.server) } }).catch(() => null);
  log(`Starting R ${config.rVersion} …`);
  emit('starting', { rVersion: config.rVersion });
  const r = startR(config, rBackend);
  try {
    await r.start();
  } catch (error) {
    r.stop();
    fail(error.message, error.code || 'R_START_FAILED');
  }
  log(`Ready. Connected to ${config.server} as "${config.name || config.runnerId}".`);
  const tidy = () => tidySavedVersions()
    .then((done) => { if (done.packed || done.removed) log(`Saved versions tidied: ${done.packed} packed, ${done.removed} unused pieces removed.`); })
    .catch(() => {});
  setTimeout(tidy, 5 * 60 * 1000).unref();
  setInterval(tidy, 6 * 60 * 60 * 1000).unref();
  emit('ready', { server: config.server, name: config.name || config.runnerId, rVersion: config.rVersion });

  let stopping = false;
  const shutdown = () => { stopping = true; r.stop(); setTimeout(() => process.exit(0), 500); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  let inFlight = 0;
  let backoff = 1000;
  let wasUnreachable = false;
  while (!stopping) {
    if (inFlight >= MAX_PARALLEL_TASKS) { await new Promise((resolve) => setTimeout(resolve, 200)); continue; }
    let response;
    try {
      response = await api(config, 'GET', '/tasks?wait=25', { timeoutMs: 40000 });
    } catch {
      log(`Server unreachable; retrying in ${Math.round(backoff / 1000)}s.`);
      emit('reconnecting');
      wasUnreachable = true;
      await new Promise((resolve) => setTimeout(resolve, backoff));
      backoff = Math.min(backoff * 2, 30000);
      continue;
    }
    backoff = 1000;
    if (wasUnreachable) { wasUnreachable = false; emit('ready', { server: config.server, name: config.name || config.runnerId, rVersion: config.rVersion }); }
    if (response.status === 401) {
      r.stop();
      fail('This runner was disconnected in the app. Run pair again.', 'RUNNER_REVOKED');
    }
    if (response.status === 204) continue;
    if (!response.ok) { await new Promise((resolve) => setTimeout(resolve, 2000)); continue; }
    const { task } = await response.json();
    inFlight += 1;
    handleTask(config, r, task)
      .then((value) => postResult(config, task.id, { ok: true, value }))
      .catch((error) => {
        // Said here too, so the person running this computer can see why. A missing
        // file on a plain read is the server checking for a completion record
        // before it starts a run, not a failure.
        const expectedMiss = task.kind === 'storage.read' && error && error.code === 'STORAGE_OBJECT_MISSING';
        if (!expectedMiss) console.error(`[runner] ${task.kind} failed: ${(error && error.code) || 'RUNNER_TASK_FAILED'}${error && error.message ? ` (${error.message})` : ''}`);
        return postResult(config, task.id, {
        ok: false,
        error: {
          code: error && typeof error.code === 'string' ? error.code : 'RUNNER_TASK_FAILED',
          message: error && error.message,
          ...(error && typeof error.consoleTail === 'string' ? { consoleTail: error.consoleTail } : {}),
        },
        });
      })
      .finally(() => { inFlight -= 1; });
  }
}

async function status() {
  const config = readConfig();
  if (!config) { log('Not connected. Run: pair --server <address>'); return; }
  const who = await api(config, 'GET', '/whoami').catch(() => null);
  if (!who) log(`Connected to ${config.server}, which is not reachable right now.`);
  else if (who.status === 401) log('This runner was disconnected in the app. Run pair again.');
  else log(`Connected to ${config.server} as "${(await who.json()).name}".`);
}

// Installs the R packages this runner needs, plus those for CellChat and
// pathway enrichment, into the user's R library. Safe to rerun.
async function installRPackages(args) {
  let rSetup;
  // Beside this script in the download, or in the app's own source folder.
  const installer = [path.join(__dirname, 'rSetup.cjs'), path.join(__dirname, '..', 'desktop', 'rSetup.cjs')].find((file) => fs.existsSync(file));
  try { rSetup = require(installer); } catch {
    return fail('The R package installer (rSetup.cjs) is not next to this runner.');
  }
  const rscript = rscriptPath();
  let status = await rSetup.checkR(rscript);
  const wanted = [...status.missing, ...(args.required ? [] : status.extraMissing)];
  if (!wanted.length) log('All R packages are installed.');
  else {
    log(`Installing ${wanted.length} R package(s): ${wanted.join(', ')}. This can take 10 to 30 minutes.`);
    await rSetup.installMissing(rscript, wanted, { onProgress: (line) => log(line) });
    status = await rSetup.checkR(rscript);
  }
  if (status.missing.length) return fail(`Still missing: ${status.missing.join(', ')}. See R's messages above.`);
  for (const analysis of status.unavailable) log(`Not installed: ${analysis.label}. The app shows it as unavailable on this computer.`);
  return undefined;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'help';
  if (command === 'pair') return pair(args);
  if (command === 'find-r') { process.stdout.write(`${rscriptPath()}\n`); return undefined; }
  if (command === 'start') return start(args);
  if (command === 'status') return status();
  if (command === 'allow-folder') return allowFolder(args._[1]);
  if (command === 'forget-folder') return forgetFolder(args._[1]);
  if (command === 'allow-unconfined-r') return setUnconfinedR(true);
  if (command === 'confine-r') return setUnconfinedR(false);
  if (command === 'folders') {
    const folders = importFolders();
    log(folders.length ? folders.join('\n') : 'No folders are shared with the app. Add one with: allow-folder <folder>');
    return undefined;
  }
  if (command === 'install-r-packages') return installRPackages(args);
  if (command === 'unpair') {
    try { fs.unlinkSync(CONFIG_PATH); } catch { /* nothing to remove */ }
    log('Disconnected. Click Disconnect on the Compute page to revoke it on the server too.');
    return undefined;
  }
  process.stdout.write('Usage: cairn-runner pair --server <url> [--name <label>] | start [--r-backend <dir>] | status | unpair | allow-folder <dir> | forget-folder <dir> | folders | allow-unconfined-r | confine-r | install-r-packages [--required]\n');
  return undefined;
}

if (require.main === module) {
  main().catch((error) => fail(error && error.message ? error.message : String(error)));
}

module.exports = { tidySavedVersions, computerKey, rChildEnv, describeRExit, confinedRServiceCommand, rServiceConfinement, listImportFiles, importCopy, allowFolder, forgetFolder, setUnconfinedR, findWindowsRscript, compareVersions, rscriptPath, EVENT_PREFIX, resolveKey, relayToR, handleTask, inspectFile, removeFile, readSmallFile, readFileRange, syncFromServer, uploadFile, runSandbox, confinement, freePort };
