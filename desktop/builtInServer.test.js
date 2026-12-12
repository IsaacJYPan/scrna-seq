import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createBuiltInServer, freePortRange, postgresEnv, readSettings } = require('./builtInServer.cjs');
const config = require('./desktopConfig.cjs');
const rSetup = require('./rSetup.cjs');
const staging = require('../scripts/stage-desktop-server.js');

const temps = [];
afterEach(() => { for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function tempDir() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-builtin-test-')); temps.push(dir); return dir; }

describe('built-in server settings', () => {
  it('generates strong secrets once and keeps them', async () => {
    const file = path.join(tempDir(), 'settings.json');
    const first = await readSettings(file);
    expect(first.sessionSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(first.sessionEpoch).toMatch(/^[0-9a-f]{32}$/);
    expect(first.databasePassword).toMatch(/^[0-9a-f]{48}$/);
    fs.writeFileSync(file, JSON.stringify(first));
    expect(await readSettings(file)).toEqual(first);
    fs.writeFileSync(file, JSON.stringify({ ...first, sessionSecret: 'short' }));
    expect((await readSettings(file)).sessionSecret).not.toBe('short');
  });

  it('gives the database none of the shell\'s Postgres settings', () => {
    const env = postgresEnv('/opt/pg', { PGHOST: 'remote', PGPASSWORD: 'x', PGDATA: '/elsewhere', PATH: '/usr/bin' });
    expect(env.PGHOST).toBeUndefined();
    expect(env.PGPASSWORD).toBeUndefined();
    expect(env.PGDATA).toBeUndefined();
    expect(env.LC_ALL).toBe('C');
  });

  it('finds consecutive free ports for the compute lanes', async () => {
    const base = await freePortRange(2);
    expect(base + 1).toBeLessThanOrEqual(49151);
    for (const port of [base, base + 1]) {
      await new Promise((resolve, reject) => {
        const server = net.createServer().once('error', reject).listen(port, '127.0.0.1', () => server.close(resolve));
      });
    }
  });

  it('says plainly when the app was packaged without the database', async () => {
    const server = createBuiltInServer({ dataDir: tempDir(), serverRoot: process.cwd(), postgresDir: path.join(tempDir(), 'missing') });
    await expect(server.start()).rejects.toMatchObject({ code: 'BUILTIN_NOT_PACKAGED' });
  });
});

describe('built-in target profile', () => {
  it('keeps one browser session whatever port the server starts on', () => {
    const a = config.normalizeTargetProfile({ ...config.BUILT_IN_PROFILE, endpoint: 'http://127.0.0.1:41000' });
    const b = config.normalizeTargetProfile({ ...config.BUILT_IN_PROFILE, endpoint: 'http://127.0.0.1:52000' });
    expect(config.targetSessionPartition(a)).toBe(config.targetSessionPartition(b));
    expect(config.targetSessionPartition(a)).not.toBe(config.targetSessionPartition({ id: 'x', name: 'Local', kind: 'local', endpoint: 'http://127.0.0.1:41000' }));
  });

  it('runs only on this computer and does not save its address', () => {
    expect(() => config.normalizeTargetProfile({ ...config.BUILT_IN_PROFILE, endpoint: 'https://analysis.example.org' }))
      .toThrow(/only on this computer/);
    const saved = config.normalizeTargetSettings({ schemaVersion: 1, selectedProfileId: 'built-in',
      profiles: [{ ...config.BUILT_IN_PROFILE, endpoint: 'http://127.0.0.1:41000' }] });
    expect(saved.profiles).toEqual([{ id: 'built-in', name: 'This computer', kind: 'builtin' }]);
  });
});

describe('finding R from an app opened outside a terminal', () => {
  it('checks the usual install folders, newest R first on Windows', () => {
    const exists = (file) => /R-4\.(4\.3|5\.1)\\bin\\x64\\Rscript\.exe$/.test(file);
    const list = () => ['R-4.4.3', 'R-4.5.1', 'notes'];
    const found = rSetup.rscriptCandidates({ platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' }, exists, list });
    expect(found[0]).toBe('C:\\Program Files\\R\\R-4.5.1\\bin\\x64\\Rscript.exe');
    expect(found).toContain('C:\\Program Files\\R\\R-4.4.3\\bin\\x64\\Rscript.exe');
    expect(rSetup.rscriptCandidates({ platform: 'darwin', env: {} })[0]).toBe('/Library/Frameworks/R.framework/Resources/bin/Rscript');
    expect(rSetup.rscriptCandidates({ platform: 'linux', env: { RSCRIPT_PATH: '/opt/R/bin/Rscript' } })[0]).toBe('/opt/R/bin/Rscript');
  });

  it('returns the first Rscript that runs', () => {
    const run = (file) => ({ status: file === '/usr/bin/Rscript' ? 0 : 1 });
    expect(rSetup.findRscript({ platform: 'linux', env: {}, run, exists: () => true })).toBe('/usr/bin/Rscript');
    expect(rSetup.findRscript({ platform: 'linux', env: {}, run: () => ({ status: 1 }), exists: () => true })).toBeNull();
  });
});

describe('staging the server for the installer', () => {
  it('ships only tracked server files, never working folders or tests', () => {
    const files = staging.trackedFiles();
    expect(files).toContain('server.js');
    expect(files).toContain('r-backend/run.R');
    expect(files).toContain('runner/cairn-runner.cjs');
    expect(files).toContain('scripts/init-postgres.js');
    expect(files.some((file) => /^r-backend\/(vault|sessions|data)\//.test(file))).toBe(false);
    expect(files.some((file) => /\.test\.[cm]?js$/.test(file) || /(^|\/)tests?\//.test(file))).toBe(false);
    expect(files.some((file) => file.startsWith('src/'))).toBe(false);
    expect(files.filter((file) => file.startsWith('desktop/'))).toEqual(['desktop/rSetup.cjs']);
  });

  it('copies the packages the server loads, not the page libraries', () => {
    const names = staging.directPackages(staging.trackedFiles());
    for (const name of ['express', 'pg', 'multer']) expect(names.has(name)).toBe(true);
    for (const name of ['react', 'plotly.js', 'vite']) expect(names.has(name)).toBe(false);
    expect(staging.packageName('@scope/pkg/sub')).toBe('@scope/pkg');
    expect(staging.packageName('node:fs')).toBeNull();
    expect(staging.packageName('./local')).toBeNull();
  });
});
