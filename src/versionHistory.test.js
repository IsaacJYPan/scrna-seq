import { describe, expect, it } from 'vitest';
import { changesSince, describeVersion, versionChain, versionHistory } from './versionHistory';

const save = (id, parentObjId, changes) => ({
  id, parentObjId, metadata: { source: 'checkpoint.save.v1', summary: { ...(changes ? { changes } : {}) } },
});
const RUN = { id: 'ao_run', parentObjId: 'ao_files', metadata: { source: 'seurat.pipeline.v1', summary: { nCells: 2698, nClusters: 9 } } };

describe('version history', () => {
  it('lists a version and the ones it continues from, newest first', () => {
    const versions = [RUN, save('ao_a', 'ao_run', {}), save('ao_b', 'ao_a', {}), save('ao_other', 'ao_run', {})];
    expect(versionChain(versions, 'ao_b').map((version) => version.id)).toEqual(['ao_b', 'ao_a', 'ao_run']);
    expect(versionChain(versions, 'ao_missing')).toEqual([]);
  });

  it('keeps later versions, and other lines, in the list when an earlier one is open', () => {
    const at = (version, minute) => ({ ...version, timestamp: `2026-12-01T10:0${minute}:00Z` });
    const versions = [
      at({ id: 'ao_files' }, 0), at(RUN, 1), at(save('ao_a', 'ao_run', {}), 2), at(save('ao_b', 'ao_a', {}), 3), at(save('ao_c', 'ao_a', {}), 4),
      at({ ...RUN, id: 'ao_run2' }, 5), at(save('ao_other', 'ao_run2', {}), 6),
      at({ id: 'ao_fork', parentObjId: 'ao_a', metadata: { source: 'checkpoint.fork.v1' } }, 7),
    ];
    const ids = (id) => versionHistory(versions, id).map((version) => version.id);
    for (const open of ['ao_run', 'ao_a', 'ao_b', 'ao_c']) expect(ids(open)).toEqual(['ao_c', 'ao_b', 'ao_a', 'ao_run', 'ao_files']);
    expect(ids('ao_other')).toEqual(['ao_other', 'ao_run2', 'ao_files']);
    expect(ids('ao_fork')).toEqual(['ao_fork', 'ao_a', 'ao_run', 'ao_files']);
    expect(ids('ao_missing')).toEqual([]);
  });

  it('starts a new history at a subset and survives a loop', () => {
    const subset = { id: 'ao_sub', parentObjId: 'ao_run', metadata: { sourceType: 'subset' } };
    expect(versionChain([RUN, subset], 'ao_sub').map((version) => version.id)).toEqual(['ao_sub']);
    expect(versionChain([save('ao_x', 'ao_y'), save('ao_y', 'ao_x')], 'ao_x')).toHaveLength(2);
  });

  it('says what each version changed', () => {
    expect(describeVersion(RUN)).toEqual(['Analyzed from the start', '2,698 cells, 9 clusters']);
    expect(describeVersion(save('a', 'b', { labelsAdded: ['cell_type'], mapsAdded: ['umap3d'] }))).toEqual(['Labels added: cell_type', 'Added 3D UMAP']);
    expect(describeVersion(save('a', 'b', { cells: { from: 2698, to: 1112 }, clusters: { from: 9, to: 12 } }))).toEqual(['Cells: 2,698 → 1,112', 'Clusters: 9 → 12']);
    expect(describeVersion(save('a', 'b', { clusters: { from: 9, to: 9 } }))).toEqual(['Cells regrouped (9 clusters)']);
    expect(describeVersion(save('a', 'b', {}))).toEqual(['Saved with no changes']);
    expect(describeVersion(save('a', 'b'))[0]).toMatch(/not recorded/);
  });

  it('collects what changed since a result was made', () => {
    const versions = [RUN, save('ao_a', 'ao_run', { labelsAdded: ['cell_type'] }), save('ao_b', 'ao_a', { labelsChanged: ['cell_type'] })];
    const since = changesSince(versions, 'ao_run', 'ao_b');
    expect(since.phrases).toEqual(['Labels added: cell_type', 'Labels edited: cell_type']);
    expect(since.groups).toBe(false);
    expect(since.sameGroups('seurat_clusters')).toBe(true);
    expect(since.sameGroups('cell_type')).toBe(false);
    expect(changesSince(versions, 'ao_b', 'ao_b')).toBeNull();
    const regrouped = [...versions, save('ao_c', 'ao_b', { clusters: { from: 9, to: 12 } }), save('ao_d', 'ao_c')];
    expect(changesSince(regrouped, 'ao_run', 'ao_c').groups).toBe(true);
    expect(changesSince(regrouped, 'ao_c', 'ao_d')).toMatchObject({ phrases: [], unrecorded: true });
  });
});
