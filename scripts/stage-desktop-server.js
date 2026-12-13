#!/usr/bin/env node
'use strict';

// Stages the files the desktop app needs to run Cairn on its own computer:
// the web service, the job workers, the R service scripts, the built pages
// (dist/) and only the Node packages the server code loads. The desktop
// installer ships the result as resources/server, next to resources/postgres
// (scripts/fetch-embedded-postgres.js).
//
//   node scripts/stage-desktop-server.js [--out build/desktop-server]
//
// Only files tracked by git are copied, so working folders such as
// r-backend/vault, r-backend/sessions or data/ never reach an installer.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// Tracked files the server, the workers and the workflow source manifest
// (backend/workflowTrust/manifest.js) read.
const INCLUDE = [
  /^server\.js$/, /^worker\.js$/, /^package\.json$/, /^package-lock\.json$/, /^Dockerfile$/,
  /^backend\//, /^shared\//, /^r-backend\//, /^trusted-methods\//, /^runner\//,
  /^desktop\/rSetup\.cjs$/,
  /^scripts\/(dev-runtime|init-postgres)\.js$/,
];
const EXCLUDE = [
  /\.test\.[cm]?js$/, /(^|\/)tests?\//, /(^|\/)__fixtures__\//, /(^|\/)\./,
  /^r-backend\/Dockerfile\.(demo|pbmc-demo)$/,
];

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\0').filter(Boolean)
    .filter((file) => INCLUDE.some((re) => re.test(file)) && !EXCLUDE.some((re) => re.test(file)));
}

function walkFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full));
    else files.push(full);
  }
  return files;
}

const SPECIFIER = /(?:require\(\s*|import\(\s*|\bfrom\s+|^\s*import\s+)(['"])([^'"\n]+)\1/gm;

function packageName(specifier) {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name) ? name : null;
}

// Packages the staged code names directly (built-ins are skipped because no
// node_modules folder exists for them).
function directPackages(files) {
  const names = new Set();
  for (const file of files) {
    if (!/\.(c|m)?js$/.test(file)) continue;
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const match of text.matchAll(SPECIFIER)) {
      const name = packageName(match[2]);
      if (name && fs.existsSync(path.join(ROOT, 'node_modules', name, 'package.json'))) names.add(name);
    }
  }
  return names;
}

// Finds `name` as Node would from inside `fromDir` (a package folder).
function resolvePackageDir(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir || !parent.startsWith(ROOT)) return null;
    dir = parent;
  }
}

function packageClosure(names) {
  const seen = new Set();
  const queue = [...names].map((name) => resolvePackageDir(name, ROOT)).filter(Boolean);
  while (queue.length) {
    const dir = queue.pop();
    if (seen.has(dir)) continue;
    seen.add(dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const deps = { ...manifest.dependencies, ...manifest.optionalDependencies };
    for (const name of Object.keys(manifest.peerDependencies || {})) deps[name] = true;
    for (const dep of Object.keys(deps)) {
      const found = resolvePackageDir(dep, dir);
      if (found) queue.push(found);
      else if (!(manifest.optionalDependencies && dep in manifest.optionalDependencies)
        && !(manifest.peerDependencies && dep in manifest.peerDependencies)) {
        throw new Error(`${path.relative(ROOT, dir)} needs ${dep}, which is not installed. Run npm ci first.`);
      }
    }
  }
  return [...seen].sort();
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function stage(outDir) {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/ is missing. Run npm run build first.');
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  const files = trackedFiles();
  for (const file of files) copyFile(path.join(ROOT, file), path.join(outDir, file));
  // Skip the .br/.gz copies made for the hosted server; the desktop app serves over loopback.
  for (const file of walkFiles(path.join(ROOT, 'dist'))) {
    if (/\.(?:br|gz)$/.test(file)) continue;
    copyFile(file, path.join(outDir, path.relative(ROOT, file)));
  }

  const packages = packageClosure(directPackages(files));
  for (const dir of packages) {
    const relative = path.relative(ROOT, dir);
    // A package's own nested node_modules are staged separately, only for the
    // dependencies that the walk reached.
    fs.cpSync(dir, path.join(outDir, relative), {
      recursive: true,
      dereference: true,
      filter: (source) => {
        const inner = path.relative(dir, source);
        return !inner.split(path.sep).includes('node_modules');
      },
    });
  }
  const bytes = walkFiles(outDir).reduce((sum, file) => sum + fs.statSync(file).size, 0);
  return { files: files.length, packages: packages.length, megabytes: Math.round(bytes / 1024 / 1024) };
}

if (require.main === module) {
  const at = process.argv.indexOf('--out');
  const outDir = path.resolve(ROOT, at > 0 ? process.argv[at + 1] : path.join('build', 'desktop-server'));
  try {
    const summary = stage(outDir);
    console.log(`[stage] ${summary.files} source files and ${summary.packages} packages (${summary.megabytes} MB) in ${path.relative(ROOT, outDir)}`);
  } catch (error) {
    console.error(`[stage] ${error.message}`);
    process.exit(1);
  }
}

module.exports = { stage, trackedFiles, directPackages, packageClosure, packageName };
