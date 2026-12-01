import { describe, it, expect } from 'vitest';

const { runtimeDriftStatus } = require('./workflowTrust/manifest');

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
