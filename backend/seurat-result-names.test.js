import { describe, it, expect } from 'vitest';

const { seuratResultDisplayName, spatialResultDisplayName } = require('./jobs/pipelineHandlers');

describe('Seurat result names', () => {
  it('names single-file results after the file and stage', () => {
    expect(seuratResultDisplayName({ originalFilename: 'pbmc.h5' }, { clusterResolution: 0.5 })).toBe('pbmc.h5 · clusters (resolution 0.5)');
    expect(seuratResultDisplayName({ originalFilename: 'pbmc.h5' }, { stopAfter: 'qc' })).toBe('pbmc.h5 · QC preview');
    expect(seuratResultDisplayName({ originalFilename: 'pbmc.h5' }, { clusterResolution: 0.8 }, null, { n_cells: 1113 }))
      .toBe('pbmc.h5 · clusters (resolution 0.8, 1,113 cells)');
  });

  it('names multi-sample results after the sample set and says when samples were integrated', () => {
    const samples = [{ conditionName: 'control' }, { conditionName: 'IFN-beta' }, { conditionName: 'Control' }];
    expect(seuratResultDisplayName({ originalFilename: 'a.h5' }, { stopAfter: 'qc' }, samples)).toBe('3 samples, 2 conditions · QC preview');
    expect(seuratResultDisplayName({}, { clusterResolution: 0.8, integrationMethod: 'rpca' }, samples))
      .toBe('3 samples, 2 conditions · clusters (resolution 0.8, RPCA-integrated)');
  });

  it('names spatial results after the Visium bundle so sections can be told apart', () => {
    expect(spatialResultDisplayName({ originalFilename: 'sectionA.zip' })).toBe('sectionA · spatial clusters');
    expect(spatialResultDisplayName({}, [{}, {}])).toBe('Spatial Seurat result (2 sections)');
    expect(spatialResultDisplayName({})).toBe('Spatial Seurat pipeline result');
  });
});
