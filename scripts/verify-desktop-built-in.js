#!/usr/bin/env node
'use strict';

// Starts the desktop app's built-in server (desktop/builtInServer.cjs) the
// way the app does, from this checkout, with PostgreSQL from build/postgres:
// creates the database, opens the web service, makes an account, stops
// everything, starts again on the same data and signs in.
//
//   node scripts/fetch-embedded-postgres.js && node scripts/verify-desktop-built-in.js
//
// PostgreSQL refuses to run as root, so run this as an ordinary user (CI does).

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBuiltInServer } = require('../desktop/builtInServer.cjs');
const { findRscript } = require('../desktop/rSetup.cjs');

const ROOT = path.resolve(__dirname, '..');

async function json(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: response.status, body, cookie: response.headers.get('set-cookie') };
}

async function main() {
  if (process.getuid && process.getuid() === 0) {
    console.log('[built-in] skipped: PostgreSQL does not run as root.');
    return;
  }
  const postgresDir = process.env.CAIRN_POSTGRES_DIR || path.join(ROOT, 'build', 'postgres');
  if (!fs.existsSync(path.join(postgresDir, 'bin'))) throw new Error('Run node scripts/fetch-embedded-postgres.js first.');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-built-in-'));
  const statuses = [];
  const exits = [];
  const make = () => createBuiltInServer({
    dataDir, serverRoot: process.env.CAIRN_TEST_SERVER_ROOT || ROOT, postgresDir,
    execPath: process.env.CAIRN_TEST_EXECUTABLE || process.execPath,
    findRscript: () => findRscript(),
    onStatus: (message) => {
      statuses.push(message);
      console.log('[built-in]', message);
    },
    onExit: (error) => exits.push(error),
  });
  const account = { email: 'built-in@example.org', displayName: 'Built In', password: 'Quiet-harbor-lantern-42' };
  try {
    let server = make();
    const first = await server.start();
    assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(statuses.includes('Creating the database (first start only)…'), 'first start creates the database');
    const compatibility = await json(new URL('/api/service/compatibility', first.url));
    assert.strictEqual(compatibility.status, 200);
    assert.strictEqual(compatibility.body.product, 'Cairn');
    const signup = await json(new URL('/api/auth/signup', first.url), {
      method: 'POST', headers: { 'content-type': 'application/json', origin: first.url }, body: JSON.stringify(account),
    });
    assert.ok([200, 201].includes(signup.status), `sign-up answered ${signup.status}: ${JSON.stringify(signup.body)}`);
    // Pages are served by the web service itself.
    const page = await fetch(first.url);
    assert.strictEqual(page.status, 200);
    assert.match(await page.text(), /<div id="root">/);
    await server.stop();
    assert.ok(!fs.existsSync(path.join(dataDir, 'postgres-16', 'postmaster.pid')), 'the database shut down cleanly');
    assert.strictEqual(exits.length, 0, `nothing stopped on its own: ${exits.map((e) => e.message).join('; ')}`);

    statuses.length = 0;
    server = make();
    const second = await server.start();
    assert.ok(!statuses.includes('Creating the database (first start only)…'), 'a second start reuses the database');
    const login = await json(new URL('/api/auth/login', second.url), {
      method: 'POST', headers: { 'content-type': 'application/json', origin: second.url },
      body: JSON.stringify({ email: account.email, password: account.password }),
    });
    assert.strictEqual(login.status, 200, `sign-in answered ${login.status}: ${JSON.stringify(login.body)}`);
    const settings = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.match(settings.sessionSecret, /^[0-9a-f]{64}$/);
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(dataDir, 'settings.json')).mode & 0o077, 0);
    await server.stop();
    console.log(`[built-in] ok: database created, account made, restarted on the same data and signed in (${first.url}, then ${second.url}).`);
  } catch (error) {
    for (const name of fs.existsSync(path.join(dataDir, 'logs')) ? fs.readdirSync(path.join(dataDir, 'logs')) : []) {
      const text = fs.readFileSync(path.join(dataDir, 'logs', name), 'utf8');
      console.error(`--- ${name} (last lines)\n${text.split('\n').slice(-25).join('\n')}`);
    }
    throw error;
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`[built-in] failed: ${error.stack || error.message}`);
  process.exit(1);
});
