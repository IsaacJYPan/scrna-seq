#!/usr/bin/env node
'use strict';

// Runs a command with the local settings from local/cairn.env:
//   node scripts/local-run.js app       the app (npm run local)
//   node scripts/local-run.js qualify   the cluster checks (npm run local:qualify)

const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const { ROOT, ENV_FILE, localEnvironment } = require('./local-env');

const COMMANDS = {
  app: [path.join('scripts', 'dev-runtime.js')],
  qualify: [path.join('scripts', 'qualify-slurm.js')],
};

// Resolves true when something accepts a connection at the database address.
function databaseAnswers(databaseUrl, timeoutMs = 2000) {
  let url;
  try { url = new URL(databaseUrl); } catch { return Promise.resolve(true); }
  if (!url.hostname) return Promise.resolve(true);
  return new Promise((resolve) => {
    const socket = net.connect({ host: url.hostname, port: Number(url.port) || 5432 });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

// The database local setup creates (docker compose service "postgres").
const SETUP_DATABASE_URL = 'postgres://scrna:scrna@127.0.0.1:5432/scrna';

function dockerRunning() {
  return spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { cwd: ROOT, stdio: 'ignore', shell: false }).status === 0;
}

// Starts the setup's database container again (it stays stopped after Docker
// restarts) and waits for it, so npm run local works without rerunning setup.
async function ensureDatabase(databaseUrl) {
  if (await databaseAnswers(databaseUrl)) return true;
  const where = (() => { try { const url = new URL(databaseUrl); return `${url.hostname}:${url.port || 5432}`; } catch { return 'its address'; } })();
  if (databaseUrl === SETUP_DATABASE_URL) {
    if (!dockerRunning()) {
      console.error('[local] The database runs in Docker, and Docker is not running. Start Docker Desktop (or the docker service), wait until it is running, then run npm run local again.');
      return false;
    }
    console.log('[local] Starting the database (docker compose up -d postgres)…');
    if (spawnSync('docker', ['compose', 'up', '-d', 'postgres'], { cwd: ROOT, stdio: 'inherit' }).status === 0) {
      for (let waited = 0; waited < 60; waited += 2) {
        if (await databaseAnswers(databaseUrl)) return true;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    console.error(`[local] The database at ${where} did not start. Check: docker compose logs postgres`);
    return false;
  }
  console.error(`[local] The database at ${where} is not answering, so Cairn cannot start. Start it, then run npm run local again.`);
  return false;
}

async function main() {
  const name = process.argv[2] || 'app';
  const command = COMMANDS[name];
  if (!command) {
    console.error(`Unknown command ${name}. Use: ${Object.keys(COMMANDS).join(', ')}.`);
    return process.exit(2);
  }
  const env = localEnvironment();
  if (!env) {
    console.error(`No local settings (${path.relative(ROOT, ENV_FILE)}). Run: npm run local:setup`);
    return process.exit(1);
  }
  if (name === 'qualify' && !env.SLURM_SSH_TARGET) {
    console.error('No cluster is configured. Run: npm run local:setup -- --slurm-target user@login-host --slurm-root /path');
    return process.exit(1);
  }
  if (name === 'app' && env.DATABASE_URL && !(await ensureDatabase(env.DATABASE_URL))) return process.exit(1);
  if (name === 'app') console.log('[local] Starting Cairn. Open http://localhost:5173 when it is ready; Ctrl+C stops it.');
  const child = spawn(process.execPath, [...command, ...process.argv.slice(3)], { cwd: ROOT, env, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  return undefined;
}

main();
