import { describe, expect, it } from 'vitest';

const { inheritedModality } = require('./analysisModality');

describe('inheritedModality', () => {
  it('carries spatial data onto a saved version or branch', () => {
    expect(inheritedModality({ modality: 'spatial', platform: '10x_visium', summary: { nCells: 1 } }))
      .toEqual({ modality: 'spatial', platform: '10x_visium' });
    expect(inheritedModality({ source: 'spatial.seurat.v1' })).toEqual({ modality: 'spatial' });
  });

  it('adds nothing for other data, and drops a malformed platform', () => {
    expect(inheritedModality({ source: 'seurat.pipeline.v1' })).toEqual({});
    expect(inheritedModality(undefined)).toEqual({});
    expect(inheritedModality({ modality: 'spatial', platform: '/srv/private' })).toEqual({ modality: 'spatial' });
  });
});
