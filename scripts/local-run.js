#!/usr/bin/env node
'use strict';

// Runs a command with the local settings from local/cairn.env:
//   node scripts/local-run.js app       the app (npm run local)
//   node scripts/local-run.js qualify   the cluster checks (npm run local:qualify)

const path = require('path');
const { spawn } = require('child_process');
const { ROOT, ENV_FILE, localEnvironment } = require('./local-env');

const COMMANDS = {
  app: [path.join('scripts', 'dev-runtime.js')],
  qualify: [path.join('scripts', 'qualify-slurm.js')],
};

function main() {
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
  if (name === 'app') console.log('[local] Starting Cairn. Open http://localhost:5173 when it is ready; Ctrl+C stops it.');
  const child = spawn(process.execPath, [...command, ...process.argv.slice(3)], { cwd: ROOT, env, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  return undefined;
}

main();
