import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createLocalRunner } = require('./localRunner.cjs');
const rSetup = require('./rSetup.cjs');
const { findWindowsRscript } = require('../runner/cairn-runner.cjs');

describe('finding R on Windows', () => {
  it('takes the newest installed R from Program Files', () => {
    const tree = {
      'C:\\Program Files\\R': ['R-4.3.3', 'R-4.5.1', 'R-4.10.0-notes'],
    };
    const exists = (file) => [
      'C:\\Program Files\\R\\R-4.3.3\\bin\\x64\\Rscript.exe',
      'C:\\Program Files\\R\\R-4.5.1\\bin\\Rscript.exe',
    ].includes(file);
    const list = (dir) => { if (!tree[dir]) throw new Error('missing'); return tree[dir]; };
    expect(findWindowsRscript({ ProgramFiles: 'C:\\Program Files' }, exists, list)).toBe('C:\\Program Files\\R\\R-4.5.1\\bin\\Rscript.exe');
  });

  it('returns null when R is not installed', () => {
    expect(findWindowsRscript({ ProgramFiles: 'C:\\Program Files' }, () => false, () => { throw new Error('none'); })).toBeNull();
  });
});

describe('R package check', () => {
  it('reads the version and missing packages R reports', () => {
    expect(rSetup.parseCheck('noise\n@@cairn-r {"version":"4.5.1","missing":["harmony"]}\n'))
      .toEqual({ version: '4.5.1', missing: ['harmony'], extraMissing: [] });
    expect(rSetup.parseCheck('no result')).toBeNull();
  });

  it('installs CRAN and Bioconductor packages through their own installers', () => {
    const script = rSetup.installScript(['Seurat', 'edgeR']);
    expect(script).toContain('install.packages(c("Seurat")');
    expect(script).toContain('install.packages.compile.from.source = "never"');
    expect(script.indexOf('install.packages.compile.from.source')).toBeLessThan(script.indexOf('install.packages(c('));
    expect(script).toContain('BiocManager::install(c("edgeR")');
    // Annotation packages have no Windows binary, so Bioconductor may fall back to source.
    expect(script).toContain('type = bioc_type');
    expect(script).toContain('"both"');
  });

  it('turns installer output into short progress lines', () => {
    expect(rSetup.progressLine("package 'Seurat' successfully unpacked and MD5 sums checked")).toBe('Installed Seurat');
    expect(rSetup.progressLine('* DONE (harmony)')).toBe('Installed harmony');
    expect(rSetup.progressLine('compiling...')).toBeNull();
  });
});

function fakeSpawn(script) {
  const calls = [];
  const spawnImpl = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = vi.fn(() => setImmediate(() => proc.emit('exit', null)));
    calls.push(args);
    setImmediate(() => script(args, proc));
    return proc;
  };
  return { spawnImpl, calls };
}
const say = (proc, event) => proc.stdout.emit('data', Buffer.from(`@@cairn ${JSON.stringify(event)}\n`));
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('local runner setup flow', () => {
  function setup({ check, spawnScript }) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-home-'));
    const states = [];
    const opened = [];
    const { spawnImpl, calls } = fakeSpawn(spawnScript || (() => {}));
    const runner = createLocalRunner({
      runnerScript: '/app/runner.cjs', rBackendDir: '/app/r-backend', homeDir: home,
      findRscript: () => 'Rscript', spawnImpl, onChange: (s) => states.push(s.phase), openPairPage: (url) => opened.push(url),
      rTools: { ...rSetup, checkR: check, installMissing: vi.fn(async () => ({ installed: ['harmony'], stillMissing: [] })) },
    });
    return { runner, home, states, opened, calls };
  }

  it('asks for R when R is missing', async () => {
    const { runner } = setup({ check: async () => { throw Object.assign(new Error('x'), { code: 'R_NOT_FOUND' }); } });
    runner.setServer('https://lab.example.org');
    await tick();
    expect(runner.status()).toMatchObject({ phase: 'needs-r', message: 'R is not installed on this computer.' });
  });

  it('offers to install missing packages, then asks to connect', async () => {
    let missing = ['harmony'];
    const { runner } = setup({ check: async () => ({ version: '4.5.1', missing, tooOld: false }) });
    runner.setServer('https://lab.example.org');
    await tick();
    expect(runner.status()).toMatchObject({ phase: 'needs-packages', missing: ['harmony'] });
    missing = [];
    await runner.install();
    expect(runner.status().phase).toBe('needs-pairing');
  });

  it('pairs through the app window and starts once approved', async () => {
    const check = async () => ({ version: '4.5.1', missing: [], tooOld: false });
    let home;
    let offered;
    const ctx = setup({
      check,
      spawnScript: (args, proc) => {
        if (args[1] === 'pair') {
          say(proc, { event: 'pair-code', userCode: 'ABCD1234', url: 'https://lab.example.org/?pair=ABCD1234' });
          offered = [ctx.runner.pendingPairCode('https://lab.example.org/'), ctx.runner.pendingPairCode('https://other.example.org')];
          fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({ server: 'https://lab.example.org', runnerToken: 't' }));
          say(proc, { event: 'paired', name: 'laptop' });
          proc.emit('exit', 0);
        } else if (args[1] === 'start') {
          say(proc, { event: 'starting', rVersion: '4.5.1' });
          say(proc, { event: 'ready', name: 'laptop' });
        }
      },
    });
    home = ctx.home;
    ctx.runner.setServer('https://lab.example.org');
    await tick();
    expect(ctx.runner.status().phase).toBe('needs-pairing');
    await ctx.runner.pair();
    await tick();
    expect(ctx.opened).toEqual(['https://lab.example.org/?pair=ABCD1234']);
    // Only the app window signed in to the same server is told the code, and
    // only while it is waiting.
    expect(offered).toEqual(['ABCD1234', null]);
    expect(ctx.runner.pendingPairCode('https://lab.example.org')).toBeNull();
    expect(ctx.runner.status()).toMatchObject({ phase: 'online', name: 'laptop' });
    expect(ctx.calls.map((args) => args[1])).toEqual(['pair', 'start']);
    expect(ctx.calls[0]).toContain('--events');
    ctx.runner.dispose();
  });

  it('asks to connect again when the computer was disconnected in the app', async () => {
    const ctx = setup({
      check: async () => ({ version: '4.5.1', missing: [], tooOld: false }),
      spawnScript: (args, proc) => {
        say(proc, { event: 'error', code: 'RUNNER_REVOKED', message: 'disconnected' });
        proc.emit('exit', 1);
      },
    });
    fs.writeFileSync(path.join(ctx.home, 'runner.json'), JSON.stringify({ server: 'https://lab.example.org', runnerToken: 't' }));
    ctx.runner.setServer('https://lab.example.org');
    await tick(); await tick();
    expect(ctx.runner.status().phase).toBe('needs-pairing');
    expect(fs.existsSync(path.join(ctx.home, 'runner.json'))).toBe(false);
  });

  it('stops retrying and says why when R keeps crashing at start', async () => {
    const ctx = setup({
      check: async () => ({ version: '4.5.1', missing: [], tooOld: false }),
      spawnScript: (args, proc) => {
        say(proc, { event: 'r-restarting', exitCode: 3221225477, reason: 'exit 0xC0000005: it crashed with an access violation' });
        say(proc, { event: 'error', code: 'R_START_CRASHED',
          message: 'R stopped while starting (exit 0xC0000005: it crashed with an access violation). Its last output: Error in dyn.load' });
        proc.emit('exit', 1);
      },
    });
    fs.writeFileSync(path.join(ctx.home, 'runner.json'), JSON.stringify({ server: 'https://lab.example.org', runnerToken: 't' }));
    ctx.runner.setServer('https://lab.example.org');
    await tick(); await tick();
    const status = ctx.runner.status();
    expect(status.phase).toBe('r-failed');
    expect(status.message).toMatch(/access violation/);
    expect(status.message).not.toMatch(/dyn.load/);
    await tick(); await tick();
    expect(ctx.calls.filter((args) => args.includes('start'))).toHaveLength(1);
    ctx.runner.dispose();
  });

  it('does not reuse a connection made for another server', async () => {
    const ctx = setup({ check: async () => ({ version: '4.5.1', missing: [], tooOld: false }) });
    fs.writeFileSync(path.join(ctx.home, 'runner.json'), JSON.stringify({ server: 'https://other.example.org', runnerToken: 't' }));
    ctx.runner.setServer('https://lab.example.org');
    await tick();
    expect(ctx.runner.status().phase).toBe('needs-pairing');
    expect(ctx.calls).toEqual([]);
  });
});
