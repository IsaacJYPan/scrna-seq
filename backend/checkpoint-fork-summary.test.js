import { describe, expect, it } from 'vitest';

const { inheritedAnalysisSummary } = require('./pgDatabase');
const { sanitizePipelineSummary } = require('./rBridge/summaries');

describe('checkpoint fork summary inheritance', () => {
  it('copies only validated source dimensions into a fork', () => {
    expect(inheritedAnalysisSummary({
      summary: {
        cells: 2643,
        features: 13714,
        density: 2.4,
        storageUri: 'C:\\private\\source.rds',
      },
    })).toEqual({ cells: 2643, features: 13714, density: 2.4 });
  });

  it('does not turn unavailable or invalid dimensions into zero', () => {
    expect(inheritedAnalysisSummary({ summary: { cells: null, features: -1 } })).toEqual({});
    expect(inheritedAnalysisSummary({})).toEqual({});
  });
});

describe('what a saved version changed', () => {
  it('keeps only known parts, counts and short names', () => {
    const read = (changes) => sanitizePipelineSummary({ summary: { n_cells: 10, changes } }).changes;
    expect(read({
      cells: { from: 2698, to: 1112 }, clusters: { from: 9, to: -1 }, normalization: true, variable_genes: 'yes',
      labels_added: ['cell_type', null], maps_changed: ['umap'], path: 'C:/private/file.rds',
    })).toEqual({ cells: { from: 2698, to: 1112 }, normalization: true, labelsAdded: ['cell_type'], mapsChanged: ['umap'] });
    expect(read([])).toEqual({});
    expect(read(undefined)).toBeUndefined();
  });
});

describe('how far a saved version went', () => {
  it('keeps known stages, including cell types set as the current labels', () => {
    const stage = (value) => sanitizePipelineSummary({ summary: { n_cells: 10, stage: value } }).stage;
    expect(stage('annotate')).toBe('annotate');
    expect(stage('umap')).toBe('umap');
    expect(stage('labels')).toBeUndefined();
  });
});
