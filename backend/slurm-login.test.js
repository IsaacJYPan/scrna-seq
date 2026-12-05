import { describe, it, expect, beforeEach } from 'vitest';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { assessLogin, checkLogin, parseProbe, clearLoginCache, PROBE_SH } = require('./executors/slurmLogin');
const { createSlurmExecutor } = require('./executors/slurm');
const { qualifySlurmTarget } = require('./executors/slurmQualification');

const SSH_ENV = { SLURM_SSH_TARGET: 'svc@login.example.org', SLURM_REMOTE_ROOT: '/scratch/cairn', SLURM_SSH_KEY: '/keys/cairn' };
const DEDICATED = 'user=svc\nhistory=0\nprivate_keys=0\nauthorized_keys=1\nkey_found=1\nkey_from=1\ndone=1\n';
const PERSONAL = 'user=ana\nhistory=2\nprivate_keys=1\nauthorized_keys=3\nkey_found=1\ndone=1\n';

function fakeTransport(loginAnswer) {
  const calls = [];
  return {
    calls,
    exec: async (argv) => {
      calls.push(argv);
      if (argv[0] === 'sinfo') return 'normal* up 4\n';
      if (argv[0] === 'sh') return loginAnswer;
      if (argv[0] === 'rm') return '';
      throw new Error(`unexpected command ${argv[0]}`);
    },
    put: async () => {}, get: async () => {},
  };
}

describe('Slurm login account check', () => {
  beforeEach(() => clearLoginCache());

  it('treats a login with history, keys or other people\'s keys as personal', () => {
    const verdict = assessLogin(parseProbe(PERSONAL), { keyPath: '/keys/cairn', acknowledged: false });
    expect(verdict).toEqual(expect.objectContaining({ personal: true, allowed: false }));
    expect(verdict.reason).toMatch(/"ana" looks like a person's own account/);
    expect(verdict.reason).toMatch(/SLURM_PERSONAL_LOGIN=1/);
    expect(verdict.signals).toHaveLength(3);
    expect(verdict.advice.join(' ')).toMatch(/from="<server IP>"/);
  });

  it('allows a personal login once acknowledged, and a dedicated one without', () => {
    expect(assessLogin(parseProbe(PERSONAL), { keyPath: '/keys/cairn', acknowledged: true }))
      .toEqual(expect.objectContaining({ personal: true, allowed: true }));
    const dedicated = assessLogin(parseProbe(DEDICATED), { keyPath: '/keys/cairn', acknowledged: false });
    expect(dedicated).toEqual(expect.objectContaining({ personal: false, allowed: true, keyLimitedToServer: true, advice: [] }));
  });

  it('counts using the default SSH keys as a personal login', () => {
    const verdict = assessLogin(parseProbe(DEDICATED), { keyPath: null, acknowledged: false });
    expect(verdict.allowed).toBe(false);
    expect(verdict.signals[0]).toMatch(/SLURM_SSH_KEY/);
  });

  it('does not refuse when the account cannot be checked', async () => {
    const result = await checkLogin({ transport: 'ssh', target: 'x@y', keyPath: null }, { exec: async () => { throw new Error('timeout'); } }, {});
    expect(result).toEqual(expect.objectContaining({ checked: false, allowed: true }));
  });

  it('reports the refusal in status and refuses to submit jobs', async () => {
    const transport = fakeTransport(PERSONAL);
    const executor = createSlurmExecutor({ db: { query: async () => ({ rows: [] }) }, env: SSH_ENV, transport });
    const status = await executor.status();
    expect(status).toEqual(expect.objectContaining({ configured: true, available: false }));
    expect(status.reason).toMatch(/person's own account/);
    await expect(executor.submitAndWait({ jobId: 'job_1', runDir: '/scratch/cairn/job_1', stage: async () => {},
      heartbeat: async () => {}, log: async () => {}, isCanceled: () => false })).rejects.toMatchObject({ code: 'SLURM_PERSONAL_LOGIN' });
    expect(transport.calls.some((argv) => argv[0] === 'sbatch')).toBe(false);

    clearLoginCache();
    const accepted = createSlurmExecutor({ db: { query: async () => ({ rows: [] }) }, env: { ...SSH_ENV, SLURM_PERSONAL_LOGIN: '1' }, transport: fakeTransport(PERSONAL) });
    const ok = await accepted.status();
    expect(ok.available).toBe(true);
    expect(ok.login.summary).toMatch(/Personal login accepted/);
  });

  it('fails qualification without submitting probe jobs on an unacknowledged personal login', async () => {
    const transport = fakeTransport(PERSONAL);
    const executor = createSlurmExecutor({ db: { query: async () => ({ rows: [] }) }, env: SSH_ENV, transport });
    const result = await qualifySlurmTarget({ db: { query: async () => ({ rows: [] }) }, executor });
    expect(result.passed).toBe(false);
    expect(result.checks.find((c) => c.name === 'reachable').passed).toBe(true);
    expect(result.checks.find((c) => c.name === 'dedicated-login')).toEqual(expect.objectContaining({ passed: false }));
    expect(transport.calls.some((argv) => argv[0] === 'sbatch')).toBe(false);
  });

  it('runs the real probe script in a shell and finds the key line options', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slurm-login-'));
    try {
      fs.mkdirSync(path.join(home, '.ssh'));
      const blob = 'AAAAC3NzaC1lZDI1NTE5AAAAIBlobBlobBlobBlobBlobBlobBlobBlobBlob';
      fs.writeFileSync(path.join(home, '.ssh', 'authorized_keys'),
        `# comment\nssh-ed25519 AAAAOtherPersonKeyOtherPersonKeyOtherPersonKey laptop\nfrom="10.0.0.5",no-pty ssh-ed25519 ${blob} cairn\n`);
      fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'private');
      fs.writeFileSync(path.join(home, '.bash_history'), 'ls\n');
      const out = spawnSync('sh', ['-c', PROBE_SH, 'cairn-login-check', blob], { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' });
      const facts = parseProbe(out.stdout);
      expect(facts).toEqual(expect.objectContaining({ history: '1', private_keys: '1', authorized_keys: '2', key_found: '1', key_from: '1', key_restricted: '1', done: '1' }));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
