#!/usr/bin/env node
'use strict';

// Puts a PostgreSQL 16 server for one platform in build/postgres, for the
// desktop app's built-in mode (desktop/builtInServer.cjs). The binaries come
// from the @embedded-postgres/<platform>-<arch> npm packages, the same major
// version the hosted service and CI use.
//
//   node scripts/fetch-embedded-postgres.js [--platform darwin|linux|win32] [--arch x64|arm64] [--out build/postgres]

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION = '16.16.0-beta.19';
const PLATFORM_NAMES = { darwin: 'darwin', linux: 'linux', win32: 'windows' };

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
}

function packageFor(platform, arch) {
  const name = PLATFORM_NAMES[platform];
  if (!name || !['x64', 'arm64'].includes(arch)) throw new Error(`No PostgreSQL build for ${platform}-${arch}.`);
  return `@embedded-postgres/${name}-${arch}@${VERSION}`;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// The macOS packages carry each library under several names as full copies.
// Keep the longest (most specific) name and make the others links to it.
function linkDuplicateLibraries(libDir) {
  const groups = new Map();
  for (const name of fs.readdirSync(libDir)) {
    const full = path.join(libDir, name);
    const stat = fs.lstatSync(full);
    if (!stat.isFile()) continue;
    const key = `${stat.size}:${sha256(full)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(name);
  }
  let saved = 0;
  for (const names of groups.values()) {
    if (names.length < 2) continue;
    names.sort((a, b) => b.length - a.length || a.localeCompare(b));
    const [keep, ...rest] = names;
    for (const name of rest) {
      saved += fs.statSync(path.join(libDir, name)).size;
      fs.rmSync(path.join(libDir, name));
      fs.symlinkSync(keep, path.join(libDir, name));
    }
  }
  return saved;
}

function fetchPostgres({ platform = process.platform, arch = process.arch, outDir } = {}) {
  const spec = packageFor(platform, arch);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-postgres-'));
  try {
    const tarball = execFileSync('npm', ['pack', spec, '--silent', '--pack-destination', work],
      { cwd: work, encoding: 'utf8', shell: process.platform === 'win32' }).trim().split('\n').pop();
    execFileSync('tar', ['-xzf', path.join(work, tarball), '-C', work]);
    const native = path.join(work, 'package', 'native');
    if (!fs.existsSync(path.join(native, 'bin'))) throw new Error(`${spec} has no native/bin folder.`);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    for (const part of ['bin', 'lib', 'share']) {
      if (fs.existsSync(path.join(native, part))) fs.cpSync(path.join(native, part), path.join(outDir, part), { recursive: true, verbatimSymlinks: true });
    }
    // Static libraries, headers and pkg-config files are for building against
    // PostgreSQL, not for running it.
    const lib = path.join(outDir, 'lib');
    if (fs.existsSync(lib)) {
      for (const name of fs.readdirSync(lib)) {
        if (name.endsWith('.a') || name === 'pkgconfig') fs.rmSync(path.join(lib, name), { recursive: true, force: true });
      }
    }
    const links = path.join(native, 'pg-symlinks.json');
    if (platform !== 'win32' && fs.existsSync(links)) {
      for (const { source, target } of JSON.parse(fs.readFileSync(links, 'utf8'))) {
        const to = path.join(outDir, path.relative('native', target));
        const from = path.join(outDir, path.relative('native', source));
        if (!fs.existsSync(from) || fs.existsSync(to)) continue;
        fs.symlinkSync(path.relative(path.dirname(to), from), to);
      }
    }
    const saved = platform === 'darwin' && fs.existsSync(lib) ? linkDuplicateLibraries(lib) : 0;
    fs.writeFileSync(path.join(outDir, 'VERSION'), `${spec}\n`);
    return { spec, saved };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const outDir = path.resolve(ROOT, arg('out', path.join('build', 'postgres')));
  try {
    const { spec, saved } = fetchPostgres({ platform: arg('platform', process.platform), arch: arg('arch', process.arch), outDir });
    console.log(`[postgres] ${spec} in ${path.relative(ROOT, outDir)}${saved ? ` (${Math.round(saved / 1024 / 1024)} MB of duplicate libraries linked)` : ''}`);
  } catch (error) {
    console.error(`[postgres] ${error.message}`);
    process.exit(1);
  }
}

module.exports = { fetchPostgres, packageFor, VERSION };
