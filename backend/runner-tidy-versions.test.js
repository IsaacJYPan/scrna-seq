import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-tidy-'));
const earlierHome = process.env.CAIRN_RUNNER_HOME;
process.env.CAIRN_RUNNER_HOME = home;
const runnerAgent = require('../runner/cairn-runner.cjs');
if (earlierHome === undefined) delete process.env.CAIRN_RUNNER_HOME;
else process.env.CAIRN_RUNNER_HOME = earlierHome;

describe('saved versions on a connected computer', () => {
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
  const matrix = crypto.randomBytes(3 * 1024 * 1024);
  const write = (job, label) => {
    const target = runnerAgent.resolveKey(`projects/proj_a/checkpoints/${job}/checkpoint.rds`, { create: true });
    fs.writeFileSync(target, Buffer.concat([Buffer.from(label), matrix]));
    return target;
  };

  it('packs day-old whole versions, keeps recent ones, and clears pieces of removed versions', async () => {
    const old = write('job_old', 'old');
    const recent = write('job_new', 'new');
    const dayAgo = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(old, dayAgo, dayAgo);
    const first = await runnerAgent.tidySavedVersions();
    expect(first.packed).toBe(1);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(recent)).toBe(true);
    const inspected = await runnerAgent.inspectFile('projects/proj_a/checkpoints/job_old/checkpoint.rds');
    expect(inspected.sizeBytes).toBe(matrix.length + 3);

    runnerAgent.removeFile('projects/proj_a/checkpoints/job_old/checkpoint.rds');
    const later = await runnerAgent.tidySavedVersions({ now: Date.now() + 2 * 60 * 60 * 1000 });
    expect(later.removed).toBeGreaterThan(0);
    expect(fs.readdirSync(path.join(home, 'storage', 'projects', 'proj_a', 'checkpoints', 'pieces'))).toHaveLength(0);
  });
});
