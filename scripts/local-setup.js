#!/usr/bin/env node
'use strict';

// Sets up a local copy of Cairn on this computer: no hosted server, the
// app runs here and is opened at http://localhost:5173. Optionally connects a
// Slurm cluster over SSH as the place heavy runs and agent R go.
//
//   npm run local:setup                       first-time setup (safe to rerun)
//   npm run local:setup -- --install-r-packages
//   npm run local:setup -- --database-url postgres://user:pass@127.0.0.1:5432/db
//   npm run local:setup -- --slurm-target me@login.hpc.edu --slurm-root /scratch/me/cairn \
//        [--slurm-key ~/.ssh/id_ed25519] [--slurm-partition p] [--slurm-account a] [--slurm-qos q]
//        [--slurm-rscript "apptainer exec /path/r.sif Rscript"] [--slurm-modules "R/4.5"]
//        [--slurm-apptainer-image /scratch/me/cairn-r.sif --slurm-image-digest sha256:...]
//   npm run local:setup -- --r-console       build the R console's sandbox image (needs Docker)
//   npm run local:setup -- --check           report only, change nothing
//
// Then: `npm run local` starts the app, `npm run local:qualify` checks the cluster.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT, ENV_FILE, readLocalEnv, writeLocalEnv } = require('./local-env');

const DOCKER_DATABASE_URL = 'postgres://scrna:scrna@127.0.0.1:5432/scrna';
const WIN = process.platform === 'win32';

const SLURM_FLAGS = {
  'slurm-target': 'SLURM_SSH_TARGET',
  'slurm-root': 'SLURM_REMOTE_ROOT',
  'slurm-key': 'SLURM_SSH_KEY',
  'slurm-port': 'SLURM_SSH_PORT',
  'slurm-known-hosts': 'SLURM_SSH_KNOWN_HOSTS',
  'slurm-partition': 'SLURM_PARTITION',
  'slurm-account': 'SLURM_ACCOUNT',
  'slurm-qos': 'SLURM_QOS',
  'slurm-rscript': 'SLURM_RSCRIPT',
  'slurm-modules': 'SLURM_MODULES',
  'slurm-apptainer-image': 'SLURM_APPTAINER_IMAGE',
  'slurm-apptainer': 'SLURM_APPTAINER',
  'slurm-image-digest': 'SLURM_SANDBOX_IMAGE_DIGEST',
  'slurm-name': 'SLURM_TARGET_NAME',
  'slurm-personal-login': 'SLURM_PERSONAL_LOGIN',
};
const BOOLEAN_FLAGS = new Set(['install-r-packages', 'check', 'no-docker', 'no-slurm', 'r-console', 'no-r-console', 'help']);
const R_CONSOLE_IMAGE_TAG = 'cairn-r:local';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const [name, inline] = token.slice(2).split(/=(.*)/s, 2);
    if (BOOLEAN_FLAGS.has(name)) { args[name] = true; continue; }
    if (name !== 'database-url' && name !== 'rscript' && !SLURM_FLAGS[name]) throw new Error(`Unknown option: --${name}`);
    const value = inline !== undefined ? inline : argv[i += 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value.`);
    args[name] = value;
  }
  return args;
}

const results = [];
function step(name, ok, detail, fix) {
  results.push({ name, ok, detail, fix });
  console.log(`${ok ? '[ok]  ' : '[todo]'} ${name}${detail ? `: ${detail}` : ''}`);
  if (!ok && fix) console.log(`       ${fix}`);
  return ok;
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', shell: WIN && /^(npm|npx)$/.test(command), ...options });
}

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const ok = (major === 22 && minor >= 15) || major === 23 || major === 24;
  return step('Node.js 22.15-24', ok, process.versions.node,
    WIN ? 'Install Node.js 24 LTS: winget install OpenJS.NodeJS.LTS' : 'Install Node.js 24 LTS from https://nodejs.org or your package manager.');
}

function checkDependencies(check) {
  // Every package package.json lists must be there: after a pull adds one,
  // the old node_modules is out of date and the app would not start.
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const absent = names.filter((name) => !fs.existsSync(path.join(ROOT, 'node_modules', name, 'package.json')));
  const none = absent.length === names.length;
  if (!absent.length) return step('JavaScript packages', true, 'installed');
  if (check) {
    return step('JavaScript packages', false, none ? 'not installed' : `out of date (missing ${absent.slice(0, 3).join(', ')}${absent.length > 3 ? ', …' : ''})`, 'Run: npm ci');
  }
  console.log(`[..]   ${none ? 'Installing' : 'Updating'} JavaScript packages (npm ci)…`);
  const result = run('npm', ['ci'], { stdio: 'inherit' });
  return step('JavaScript packages', result.status === 0, result.status === 0 ? 'installed' : 'npm ci failed', 'Run npm ci and read its error.');
}

function rscriptCandidates(explicit) {
  const list = [];
  if (explicit) list.push(explicit);
  if (process.env.RSCRIPT_PATH) list.push(process.env.RSCRIPT_PATH);
  list.push('Rscript');
  if (WIN) {
    for (const base of [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      const dir = base && path.join(base, 'R');
      if (!dir || !fs.existsSync(dir)) continue;
      const versions = fs.readdirSync(dir).filter((name) => /^R-\d/.test(name)).sort().reverse();
      for (const version of versions) list.push(path.join(dir, version, 'bin', 'Rscript.exe'));
    }
  } else if (process.platform === 'darwin') {
    list.push('/Library/Frameworks/R.framework/Resources/bin/Rscript', '/opt/homebrew/bin/Rscript', '/usr/local/bin/Rscript');
  }
  return list;
}

function findRscript(explicit) {
  for (const candidate of rscriptCandidates(explicit)) {
    const result = run(candidate, ['--version']);
    if (result.status === 0) return candidate;
  }
  return null;
}

async function checkR(args, check) {
  const rscript = findRscript(args.rscript);
  if (!step('R', Boolean(rscript), rscript || 'Rscript not found',
    WIN ? 'Install R 4.5: winget install RProject.R  (then rerun; or pass --rscript "C:\\Program Files\\R\\R-4.5.x\\bin\\Rscript.exe")'
      : 'Install R 4.5 from https://cloud.r-project.org (or your package manager), then rerun.')) return null;
  const rSetup = require('../desktop/rSetup.cjs');
  let status = await rSetup.checkR(rscript).catch((error) => ({ error }));
  if (status.error) {
    step('R packages', false, `could not run R: ${status.error.message}`);
    return rscript;
  }
  if (rSetup.compareVersions(status.version, rSetup.MIN_R_VERSION) < 0) {
    step('R version', false, status.version, `R ${rSetup.MIN_R_VERSION} or newer is needed; install R 4.5.`);
    return rscript;
  }
  const wanted = [...status.missing, ...(status.extraMissing || [])];
  if (wanted.length && args['install-r-packages'] && !check) {
    console.log(`[..]   Installing R packages: ${wanted.join(', ')} (this can take a while)…`);
    await rSetup.installMissing(rscript, wanted, { onProgress: (line) => console.log(`       ${line}`) }).catch(() => {});
    status = await rSetup.checkR(rscript);
  }
  step('R packages', status.missing.length === 0,
    status.missing.length ? `missing ${status.missing.join(', ')}` : `R ${status.version}, all required packages`,
    'Rerun with --install-r-packages (installs into your user R library from CRAN and Bioconductor).');
  // Extra analyses are optional: the app runs without them and shows them as unavailable.
  for (const [key, group] of Object.entries(rSetup.EXTRA_ANALYSES)) {
    const off = (status.unavailable || []).some((a) => a.key === key);
    if (!off) { step(group.label, true, 'installed'); continue; }
    console.log(`[note] ${group.label}: not installed. Rerun with --install-r-packages${key === 'cellchat'
      ? ' (CellChat is built from source: needs Rtools on Windows or the Xcode command-line tools on macOS)' : ''}.`);
  }
  return rscript;
}

async function canConnect(databaseUrl) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

async function prepareDatabase(args, existing, check) {
  const databaseUrl = args['database-url'] || existing.DATABASE_URL || process.env.DATABASE_URL || DOCKER_DATABASE_URL;
  if (await canConnect(databaseUrl)) {
    step('Database', true, 'reachable');
    return databaseUrl;
  }
  if (databaseUrl !== DOCKER_DATABASE_URL || args['no-docker']) {
    step('Database', false, 'cannot connect with the configured database URL',
      'Start PostgreSQL 16, or pass --database-url postgres://user:password@127.0.0.1:5432/dbname');
    return databaseUrl;
  }
  const docker = run('docker', ['info', '--format', '{{.ServerVersion}}']);
  if (docker.status !== 0) {
    step('Database', false, 'no database, and Docker is not running',
      WIN ? 'Start Docker Desktop (install: winget install Docker.DockerDesktop), or install PostgreSQL 16 and pass --database-url.'
        : 'Start Docker, or install PostgreSQL 16 and pass --database-url.');
    return databaseUrl;
  }
  if (check) {
    step('Database', false, 'not started', 'Run setup without --check to start it in Docker.');
    return databaseUrl;
  }
  console.log('[..]   Starting PostgreSQL in Docker (docker compose up -d postgres)…');
  const up = run('docker', ['compose', 'up', '-d', 'postgres'], { stdio: 'inherit' });
  if (up.status !== 0) {
    step('Database', false, 'docker compose could not start PostgreSQL', 'Read the docker output above.');
    return databaseUrl;
  }
  for (let i = 0; i < 60; i += 1) {
    if (await canConnect(databaseUrl)) {
      step('Database', true, 'PostgreSQL in Docker');
      return databaseUrl;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  step('Database', false, 'PostgreSQL did not accept connections within 60 s', 'Check: docker compose logs postgres');
  return databaseUrl;
}

function initSchema(databaseUrl, check) {
  if (check) return true;
  const result = run(process.execPath, [path.join('scripts', 'init-postgres.js')], {
    env: { ...process.env, DATABASE_URL: databaseUrl, NODE_ENV: 'development' },
  });
  return step('Database schema', result.status === 0, result.status === 0 ? 'up to date' : (result.stderr || result.stdout).trim().split('\n').pop(),
    'Run: npm run local:setup again, and read the error above.');
}

function slurmSettings(args, existing) {
  const values = {};
  if (args['no-slurm']) return values;
  for (const [flag, key] of Object.entries(SLURM_FLAGS)) {
    const value = args[flag] !== undefined ? args[flag] : existing[key];
    if (value !== undefined && value !== '') values[key] = flag === 'slurm-key' || flag === 'slurm-known-hosts' ? path.resolve(value.replace(/^~(?=$|[/\\])/, os.homedir())) : value;
  }
  // Here the app runs on the person's own computer, which already holds their
  // cluster key, so using their own login exposes nothing new. A shared server
  // should use a dedicated account instead (see docs/agent-automation.md).
  if (values.SLURM_SSH_TARGET && values.SLURM_PERSONAL_LOGIN === undefined) values.SLURM_PERSONAL_LOGIN = '1';
  return values;
}

function checkSlurm(values) {
  if (!values.SLURM_SSH_TARGET) {
    step('Cluster (optional)', true, 'not connected; analyses run on this computer');
    return;
  }
  const { slurmConfig } = require('../backend/executors/slurm');
  const config = slurmConfig({ ...values });
  if (!config.enabled) {
    step('Cluster settings', false, config.invalid ? `invalid ${config.invalid}` : 'incomplete',
      'Need --slurm-target user@login-host and --slurm-root /absolute/folder/on/the/cluster.');
    return;
  }
  const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15'];
  if (values.SLURM_SSH_PORT) sshArgs.push('-p', values.SLURM_SSH_PORT);
  if (values.SLURM_SSH_KEY) sshArgs.push('-i', values.SLURM_SSH_KEY, '-o', 'IdentitiesOnly=yes');
  if (values.SLURM_SSH_KNOWN_HOSTS) sshArgs.push('-o', `UserKnownHostsFile=${values.SLURM_SSH_KNOWN_HOSTS}`, '-o', 'StrictHostKeyChecking=yes');
  const probe = run('ssh', [...sshArgs, values.SLURM_SSH_TARGET, '--', 'sinfo --version && mkdir -p', `'${values.SLURM_REMOTE_ROOT}'`], { timeout: 30000 });
  const error = (probe.stderr || 'ssh failed').trim().split('\n').pop();
  const hostKey = /Host key verification failed/i.test(probe.stderr || '');
  step('Cluster login', probe.status === 0, probe.status === 0 ? `${values.SLURM_SSH_TARGET}: ${probe.stdout.trim().split('\n')[0]}` : error,
    hostKey
      ? `This computer has not seen the cluster's host key yet. Log in once by hand (ssh ${values.SLURM_SSH_PORT ? `-p ${values.SLURM_SSH_PORT} ` : ''}${values.SLURM_SSH_TARGET}), check and accept the fingerprint, then rerun.`
      : /sinfo: (command )?not found/i.test(probe.stderr || '')
        ? 'Logged in, but sinfo was not found: use the cluster\'s Slurm login node, or ask its admins which host runs sbatch.'
        : 'SSH must log in without a password prompt: create a key (ssh-keygen -t ed25519), add the .pub file to ~/.ssh/authorized_keys on the cluster, and pass --slurm-key.');
  if (config.sandboxConfigured) step('Cluster sandbox for agent R', true, values.SLURM_APPTAINER_IMAGE || 'custom command');
  else {
    console.log('[note] Cluster sandbox for agent R: not configured. Seurat pipelines can run on the cluster; agent R needs');
    console.log('       --slurm-apptainer-image /path/cairn-r.sif --slurm-image-digest sha256:<sha256 of the .sif>, then npm run local:qualify.');
  }
}

// The R console and agent R run each script in a fresh no-network container
// built from r-backend/Dockerfile. `npm run local` starts the sandbox broker
// whenever EXPERT_R_SANDBOX_IMAGE names that image by its sha256 id.
function imageId(tag) {
  const inspect = run('docker', ['image', 'inspect', tag, '--format', '{{.Id}}']);
  const id = inspect.status === 0 ? inspect.stdout.trim() : '';
  return /^sha256:[0-9a-f]{64}$/.test(id) ? id : null;
}

function rConsoleSettings(args, existing, check) {
  if (args['no-r-console']) {
    step('R console (optional)', true, 'turned off');
    return {};
  }
  const current = existing.EXPERT_R_SANDBOX_IMAGE;
  if (!args['r-console']) {
    if (!current) {
      console.log('[note] R console: off. To turn it on (needs Docker; the first build takes 30-60 minutes):');
      console.log('       npm run local:setup -- --r-console');
      return {};
    }
    const present = run('docker', ['image', 'inspect', current, '--format', '{{.Id}}']).status === 0;
    step('R console sandbox image', present, present ? current.slice(0, 19) : 'the recorded image is gone',
      'Rebuild it with: npm run local:setup -- --r-console  (or turn the console off with --no-r-console)');
    return { EXPERT_R_SANDBOX_IMAGE: current };
  }
  if (run('docker', ['info', '--format', '{{.ServerVersion}}']).status !== 0) {
    step('R console sandbox image', false, 'Docker is not running', 'Start Docker Desktop (or the docker service) and rerun with --r-console.');
    return current ? { EXPERT_R_SANDBOX_IMAGE: current } : {};
  }
  if (!check) {
    console.log(`[..]   Building ${R_CONSOLE_IMAGE_TAG} from r-backend/Dockerfile (30-60 minutes the first time)…`);
    const build = run('docker', ['build', '-t', R_CONSOLE_IMAGE_TAG, '-f', path.join('r-backend', 'Dockerfile'), 'r-backend'], { stdio: 'inherit' });
    if (build.status !== 0) {
      step('R console sandbox image', false, 'docker build failed', 'Read the build output above, then rerun with --r-console.');
      return current ? { EXPERT_R_SANDBOX_IMAGE: current } : {};
    }
  }
  const id = imageId(R_CONSOLE_IMAGE_TAG);
  step('R console sandbox image', Boolean(id), id ? `${R_CONSOLE_IMAGE_TAG} ${id.slice(0, 19)}` : 'not built', 'Rerun: npm run local:setup -- --r-console');
  return id ? { EXPERT_R_SANDBOX_IMAGE: id } : {};
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = require('net').createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

// The app uses 5173 (pages), PORT (default 3000, the API) and 8000-8101
// (its own R processes). Something else on them stops it from starting.
// The built-in PBMC 3k demo reads data/pbmc3k from 10x Genomics. Optional:
// your own files work without it, so a failed download is only reported.
function demoData(check) {
  const dir = path.join(ROOT, 'data', 'pbmc3k', 'filtered_gene_bc_matrices', 'hg19');
  if (fs.existsSync(dir)) return console.log('[ok]   PBMC 3k demo data: downloaded');
  if (check) return console.log('[note] PBMC 3k demo data: not downloaded (optional; setup downloads it)');
  console.log('[..]   Downloading the PBMC 3k demo data (about 7 MB)…');
  const result = run(process.execPath, [path.join('scripts', 'download_sample_data.js')]);
  if (result.status === 0 && fs.existsSync(dir)) return console.log('[ok]   PBMC 3k demo data: downloaded');
  console.log('[note] PBMC 3k demo data: download failed (optional; only the built-in demo needs it).');
  console.log('       Retry later with: node scripts/download_sample_data.js');
  return undefined;
}

// True when this app's own server answers on the port (npm run local is running).
// Plain http without keep-alive: an open fetch socket makes Node on Windows
// abort when setup exits.
function cairnRunning(port) {
  return new Promise((resolve) => {
    const request = require('http').get({ host: '127.0.0.1', port, path: '/livez', agent: false, timeout: 1500 }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        try { resolve(JSON.parse(body)?.role === 'web'); } catch { resolve(false); }
      });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

async function checkPorts(values) {
  const web = Number(values.PORT || 3000);
  const busy = [];
  for (const port of [5173, web, Number(values.PLUMBER_PORT || 8000)]) if (!(await portFree(port))) busy.push(port);
  // Rerunning setup beside a running copy (for example after --r-console) is
  // fine: the ports are the app's own. It needs a restart to use new settings.
  if (busy.includes(web) && await cairnRunning(web)) {
    return step('Ports', true, 'the app is running; stop it (Ctrl+C) and start it again with npm run local to use these settings');
  }
  return step('Ports free', busy.length === 0, busy.length ? `in use: ${busy.join(', ')}` : `5173, ${web}`,
    busy.includes(5173) && busy.includes(web) ? 'The app looks already running (npm run local); stop it with Ctrl+C before rerunning setup.'
      : busy.includes(web) ? `Stop what uses port ${web}, or add PORT=<free port> to ${path.relative(ROOT, ENV_FILE)}.`
      : 'Stop the program using it (an earlier copy of the app still running?).');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 18).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return 0;
  }
  const check = Boolean(args.check);
  const existing = readLocalEnv() || {};
  console.log(`Cairn local setup (${check ? 'check only' : 'setup'}) in ${ROOT}\n`);

  if (!checkNode()) return 1;
  if (!checkDependencies(check)) return 1;
  const rscript = await checkR(args, check);
  const databaseUrl = await prepareDatabase(args, existing, check);
  const databaseReady = results.find((r) => r.name === 'Database')?.ok;
  if (databaseReady) initSchema(databaseUrl, check);

  const slurm = slurmSettings(args, existing);
  const rConsole = rConsoleSettings(args, existing, check);
  // Settings the user added by hand are kept; cluster and R console settings
  // come only from their own steps, so --no-slurm and --no-r-console remove them.
  const kept = Object.fromEntries(Object.entries(existing).filter(([key]) => !Object.values(SLURM_FLAGS).includes(key) && !['EXPERT_R_SANDBOX_IMAGE', 'PRIVATE_R_KERNEL_ENABLED'].includes(key)));
  const values = {
    ...kept,
    NODE_ENV: 'development',
    APP_DEPLOYMENT_MODE: 'private',
    DATABASE_URL: databaseUrl,
    SESSION_SECRET: existing.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    SESSION_EPOCH: existing.SESSION_EPOCH || crypto.randomBytes(16).toString('hex'),
    RSCRIPT_PATH: rscript && rscript !== 'Rscript' ? rscript : existing.RSCRIPT_PATH,
    CAIRN_OPEN_DEVELOPMENT: existing.CAIRN_OPEN_DEVELOPMENT || '1',
    PORT: existing.PORT,
    PLUMBER_PORT: existing.PLUMBER_PORT,
    ...slurm,
    ...rConsole,
    // The same image also runs the interactive console (one container per session).
    ...(rConsole.EXPERT_R_SANDBOX_IMAGE ? { PRIVATE_R_KERNEL_ENABLED: existing.PRIVATE_R_KERNEL_ENABLED || 'true' } : {}),
  };
  if (!check) {
    writeLocalEnv(values, {
      CAIRN_OPEN_DEVELOPMENT: 'Every method approved; agents set up their own studies. Set to 0 to require approvals.',
      SLURM_SSH_TARGET: 'Cluster: runs chosen for "Slurm cluster" go here over SSH.',
      SLURM_PERSONAL_LOGIN: 'Your own cluster login is fine while the app runs only on this computer; a shared server should use a dedicated account and remove this.',
      EXPERT_R_SANDBOX_IMAGE: 'R console and agent R: each script runs in a fresh no-network container of this image.',
      PRIVATE_R_KERNEL_ENABLED: 'Interactive R console: variables persist between commands in a private container. Set to false to offer scripts only.',
    });
    step('Settings', true, path.relative(ROOT, ENV_FILE));
  }
  checkSlurm(slurm);
  demoData(check);
  await checkPorts({ ...existing, ...values });

  const todo = results.filter((r) => !r.ok);
  console.log('');
  if (todo.length) {
    console.log(`${todo.length} item(s) to fix: ${todo.map((r) => r.name).join(', ')}. Fix them and rerun npm run local:setup.`);
    return 1;
  }
  console.log('Ready. Start the app with:  npm run local');
  console.log('Then open http://localhost:5173 and create an account (the first account is yours).');
  if (slurm.SLURM_SSH_TARGET) console.log('Check the cluster with:     npm run local:qualify');
  if (rConsole.EXPERT_R_SANDBOX_IMAGE) console.log('The R console is on; Docker must be running while the app is.');
  return 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (error) => {
    console.error(`[local:setup] ${error.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, slurmSettings };
