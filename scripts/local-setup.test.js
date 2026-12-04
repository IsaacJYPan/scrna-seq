import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { parseEnv, formatEnv, writeLocalEnv, localEnvironment } = require('./local-env');
const { parseArgs, slurmSettings } = require('./local-setup');

describe('local settings file', () => {
  it('round-trips values, skips empty ones and lets the environment win', () => {
    const text = formatEnv({ DATABASE_URL: 'postgres://a:b@127.0.0.1:5432/db', SLURM_RSCRIPT: 'apptainer exec /x.sif Rscript', EMPTY: '' },
      { DATABASE_URL: 'Database' });
    expect(text).toContain('# Database\nDATABASE_URL=postgres://a:b@127.0.0.1:5432/db');
    expect(text).not.toContain('EMPTY');
    expect(parseEnv(text)).toEqual({ DATABASE_URL: 'postgres://a:b@127.0.0.1:5432/db', SLURM_RSCRIPT: 'apptainer exec /x.sif Rscript' });
    expect(parseEnv('PORT=1\r\n# x=1\nlower=2\n=3\nQ="a b"\n')).toEqual({ PORT: '1', Q: 'a b' });

    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'local-env-')), 'local', 'cairn.env');
    expect(localEnvironment({}, file)).toBeNull();
    writeLocalEnv({ PORT: '3002', SESSION_SECRET: 's' }, {}, file);
    expect(localEnvironment({ PORT: '4000', OTHER: undefined }, file)).toMatchObject({ PORT: '4000', SESSION_SECRET: 's' });
  });
});

describe('local setup options', () => {
  it('parses flags and refuses unknown or valueless ones', () => {
    expect(parseArgs(['--check', '--slurm-target', 'me@login.hpc.edu', '--slurm-root=/scratch/me'])).toEqual({
      check: true, 'slurm-target': 'me@login.hpc.edu', 'slurm-root': '/scratch/me' });
    expect(() => parseArgs(['--bogus'])).toThrow(/Unknown option/);
    expect(() => parseArgs(['--slurm-target'])).toThrow(/needs a value/);
    expect(() => parseArgs(['stray'])).toThrow(/Unexpected argument/);
  });

  it('keeps earlier cluster settings, expands ~ in key paths, and drops them with --no-slurm', () => {
    const existing = { SLURM_SSH_TARGET: 'me@old', SLURM_REMOTE_ROOT: '/scratch/me' };
    const values = slurmSettings({ 'slurm-target': 'me@new', 'slurm-key': '~/.ssh/id_ed25519' }, existing);
    expect(values).toMatchObject({ SLURM_SSH_TARGET: 'me@new', SLURM_REMOTE_ROOT: '/scratch/me' });
    expect(values.SLURM_SSH_KEY).toBe(path.join(os.homedir(), '.ssh', 'id_ed25519'));
    expect(slurmSettings({ 'no-slurm': true }, existing)).toEqual({});
  });
});
