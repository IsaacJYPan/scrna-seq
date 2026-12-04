'use strict';

// The settings of a local copy of the app: one file, local/cairn.env,
// written by `npm run local:setup` and read by `npm run local` and
// `npm run local:qualify`. Values already set in the environment win.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOCAL_DIR = path.join(ROOT, 'local');
const ENV_FILE = path.join(LOCAL_DIR, 'cairn.env');

function parseEnv(text) {
  const values = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (/^[A-Z][A-Z0-9_]*$/.test(key)) values[key] = value;
  }
  return values;
}

function quote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_@%+=:,./\\-]*$/.test(text) ? text : `"${text.replace(/"/g, '')}"`;
}

function formatEnv(values, comments = {}) {
  const lines = ['# Local Cairn settings, written by `npm run local:setup`.',
    '# Keep this file private: it holds the session secret and database password.', ''];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === '') continue;
    if (comments[key]) lines.push(`# ${comments[key]}`);
    lines.push(`${key}=${quote(value)}`);
  }
  return `${lines.join('\n')}\n`;
}

function readLocalEnv(file = ENV_FILE) {
  try { return parseEnv(fs.readFileSync(file, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function writeLocalEnv(values, comments, file = ENV_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, formatEnv(values, comments), { mode: 0o600 });
}

// The process environment with the local settings filled in underneath it.
function localEnvironment(env = process.env, file = ENV_FILE) {
  const values = readLocalEnv(file);
  if (!values) return null;
  return { ...values, ...Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== '')) };
}

module.exports = { ROOT, LOCAL_DIR, ENV_FILE, parseEnv, formatEnv, readLocalEnv, writeLocalEnv, localEnvironment };
