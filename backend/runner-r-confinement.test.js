import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const R_BACKEND = path.resolve(__dirname, '../r-backend');

// The runner's long-running analysis R service runs confined on Linux: only
// its storage folder is writable, and the account's other files, the runner's
// own token file and outbound network are out of reach.
describe('runner analysis R confinement', () => {
  let home;
  let runner;
  const before = {};

  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-r-confine-'));
    for (const name of ['CAIRN_RUNNER_HOME', 'CAIRN_RUNNER_CONFINE_R']) before[name] = process.env[name];
    process.env.CAIRN_RUNNER_HOME = home;
    delete process.env.CAIRN_RUNNER_CONFINE_R;
    const modulePath = require.resolve('../runner/cairn-runner.cjs');
    delete require.cache[modulePath];
    runner = require(modulePath);
    fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({ runnerToken: 'secret-runner-token' }), { mode: 0o600 });
  });
  afterAll(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('launches R with only the storage and service folders writable and only its own port open', () => {
    const conf = { confined: true, helper: path.join(R_BACKEND, 'confine.py') };
    const { command, env } = runner.confinedRServiceCommand(conf, R_BACKEND, 41234, { API_TOKEN: 'r-token' });
    const writes = command.flatMap((arg, i) => (arg === '--write' ? [command[i + 1]] : []));
    expect(writes).toEqual([path.join(home, 'storage'), path.join(home, 'r-service')]);
    expect(command).toContain('--confine-reads');
    expect(command.slice(command.indexOf('--bind-port'), command.indexOf('--bind-port') + 2)).toEqual(['--bind-port', '41234']);
    expect(command.slice(command.indexOf('--') + 1).at(-1)).toBe(path.join(R_BACKEND, 'run.R'));
    // The runner's own folder (with runner.json) is never readable as a whole.
    const reads = command.flatMap((arg, i) => (arg === '--read' ? [command[i + 1]] : []));
    expect(reads.some((dir) => home.startsWith(dir) && dir !== path.dirname(R_BACKEND))).toBe(false);
    expect(env.HOME).toBe(path.join(home, 'r-service', 'home'));
    expect(env.TMPDIR).toBe(path.join(home, 'r-service', 'tmp'));
    expect(env.CAIRN_ORIGINAL_HOME).toBe(os.homedir());
    expect(env.API_TOKEN).toBe('r-token');
  });

  it('can be turned off, and refuses to start when confinement is required but unavailable', () => {
    process.env.CAIRN_RUNNER_CONFINE_R = '0';
    try {
      expect(runner.rServiceConfinement(R_BACKEND)).toEqual(expect.objectContaining({ confined: false }));
    } finally { delete process.env.CAIRN_RUNNER_CONFINE_R; }
    const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-r-no-helper-'));
    process.env.CAIRN_RUNNER_CONFINE_R = 'require';
    try {
      expect(() => runner.rServiceConfinement(missing)).toThrow(/cannot be confined/);
    } finally {
      delete process.env.CAIRN_RUNNER_CONFINE_R;
      fs.rmSync(missing, { recursive: true, force: true });
    }
  });

  const kernelReady = process.platform === 'linux' && spawnSync('Rscript', ['--version']).status === 0;
  it.runIf(kernelReady)('lets R write its storage but not read the token file, write elsewhere or connect out', () => {
    const conf = runner.rServiceConfinement(R_BACKEND);
    if (!conf.confined) return; // Kernel without Landlock: the runner logs that R is unconfined.
    const storage = path.join(home, 'storage');
    const probe = [
      't <- function(name, expr) cat(name, if (isTRUE(tryCatch({force(expr); TRUE}, error = function(e) FALSE, warning = function(w) FALSE))) "allowed" else "refused", "\\n")',
      `t("storage", writeLines("x", ${JSON.stringify(path.join(storage, 'probe.txt'))}))`,
      `t("token", readLines(${JSON.stringify(path.join(home, 'runner.json'))}))`,
      `t("outside", writeLines("x", ${JSON.stringify(path.join(path.dirname(home), `escape-${process.pid}.txt`))}))`,
      't("network", { con <- socketConnection("1.1.1.1", 443, timeout = 3); close(con) })',
    ].join('\n');
    const { command, env } = runner.confinedRServiceCommand(conf, R_BACKEND, 41235, { PATH: process.env.PATH, LANG: 'C.UTF-8' });
    command.splice(command.length - 1, 1, '-e', probe);
    const result = spawnSync('python3', command, { env, encoding: 'utf8', timeout: 60_000 });
    expect(result.stdout).toMatch(/storage allowed/);
    expect(result.stdout).toMatch(/token refused/);
    expect(result.stdout).toMatch(/outside refused/);
    if (conf.network) expect(result.stdout).toMatch(/network refused/);
    expect(fs.existsSync(path.join(path.dirname(home), `escape-${process.pid}.txt`))).toBe(false);
  }, 90_000);
});
