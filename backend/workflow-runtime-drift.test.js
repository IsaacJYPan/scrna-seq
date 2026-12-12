import { afterEach, beforeEach, describe, it, expect } from 'vitest';

const {
  runtimeDriftStatus, configuredRuntime, loadDefaultRuntime, recordDefaultRuntime,
} = require('./workflowTrust/manifest');

const profile = (packages, extra = {}) => ({
  schema: 'cairn.workflow-runtime.v1', imageDigest: `sha256:${'a'.repeat(64)}`, rVersion: '4.3.3',
  packages, ...extra,
});

describe('running R compared with the pinned runtime', () => {
  const pinned = profile([{ name: 'Seurat', version: '5.0.1' }, { name: 'edgeR', version: '4.0.0' }]);

  it('matches regardless of package order', async () => {
    const running = profile([{ name: 'edgeR', version: '4.0.0' }, { name: 'Seurat', version: '5.0.1' }]);
    expect(await runtimeDriftStatus(async () => running, { pinned: () => pinned })).toEqual({ status: 'match' });
  });

  it('names what was installed, removed or upgraded since pinning', async () => {
    const running = profile([{ name: 'Seurat', version: '5.1.0' }, { name: 'presto', version: '1.0.0' }],
      { imageDigest: `sha256:${'b'.repeat(64)}` });
    expect(await runtimeDriftStatus(async () => running, { pinned: () => pinned })).toEqual({
      status: 'differs', rVersion: null, added: ['presto 1.0.0'], removed: ['edgeR 4.0.0'], changed: ['Seurat 5.0.1 → 5.1.0'],
    });
  });

  it('reports a missing pin, an unreadable pin and an unreachable R separately', async () => {
    expect(await runtimeDriftStatus(async () => pinned, { pinned: () => null })).toEqual({ status: 'unpinned' });
    expect(await runtimeDriftStatus(async () => pinned, { pinned: () => { throw new Error('bad'); } })).toEqual({ status: 'invalid_pin' });
    expect(await runtimeDriftStatus(async () => { throw new Error('down'); }, { pinned: () => pinned })).toEqual({ status: 'unavailable' });
  });
});

describe('the default R when no runtime file is set', () => {
  const store = (saved = null) => {
    const db = { saved, writes: 0 };
    db.getWorkflowRuntimeDefault = async () => db.saved;
    db.saveWorkflowRuntimeDefault = async (value) => { db.saved = value; db.writes += 1; };
    return db;
  };
  const file = process.env.CAIRN_WORKFLOW_RUNTIME_FILE;
  beforeEach(async () => { delete process.env.CAIRN_WORKFLOW_RUNTIME_FILE; await loadDefaultRuntime(store()); });
  afterEach(() => { if (file !== undefined) process.env.CAIRN_WORKFLOW_RUNTIME_FILE = file; else delete process.env.CAIRN_WORKFLOW_RUNTIME_FILE; });
  const running = profile([{ name: 'Seurat', version: '5.5.1' }]);

  it('is the R the server runs, and the worker reads the same record', async () => {
    const db = store();
    expect(configuredRuntime()).toBeNull();
    await recordDefaultRuntime(db, async () => running);
    await recordDefaultRuntime(db, async () => running);
    expect(db.writes).toBe(1);
    expect(configuredRuntime()).toEqual(running);
    expect(configuredRuntime('slurm')).toBeNull();
    await loadDefaultRuntime(store());
    expect(configuredRuntime()).toBeNull();
    await loadDefaultRuntime(db);
    expect(configuredRuntime()).toEqual(running);
  });

  it('follows a changed R, and refuses a reply without a full identity', async () => {
    const db = store(running);
    await loadDefaultRuntime(db);
    await expect(recordDefaultRuntime(db, async () => ({ ...running, imageDigest: '' }))).rejects.toThrow();
    expect(configuredRuntime()).toEqual(running);
    const upgraded = profile([{ name: 'Seurat', version: '5.6.0' }], { imageDigest: `sha256:${'c'.repeat(64)}` });
    await recordDefaultRuntime(db, async () => upgraded);
    expect(configuredRuntime()).toEqual(upgraded);
  });

  it('never replaces a runtime the operator named', async () => {
    process.env.CAIRN_WORKFLOW_RUNTIME_FILE = 'operator.json';
    const db = store();
    expect(await recordDefaultRuntime(db, async () => running)).toBeNull();
    expect(db.writes).toBe(0);
  });
});
