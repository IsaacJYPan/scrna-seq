import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import SeuratPipelineSettings from './SeuratPipelineSettings';
import { DEFAULT_SEURAT_PIPELINE_PARAMS, SEURAT_NUMERIC_CONTROLS, pipelineSettingProblems } from './seuratPipelinePanelModel';

describe('pipelineSettingProblems', () => {
  it('accepts the defaults', () => {
    expect(pipelineSettingProblems(DEFAULT_SEURAT_PIPELINE_PARAMS)).toEqual({});
  });

  it('flags blank, out-of-range and fractional values', () => {
    const problems = pipelineSettingProblems({ ...DEFAULT_SEURAT_PIPELINE_PARAMS, minCells: -5, pcaDims: '', clusterDims: 2.5 });
    expect(problems.minCells).toBe('Use a number from 0 to 10,000.');
    expect(problems.pcaDims).toMatch(/^Enter a number/);
    expect(problems.clusterDims).toBe('Use a whole number.');
  });

  it('requires the QC maximum above the minimum, and skips QC fields when the filter is off', () => {
    const swapped = { ...DEFAULT_SEURAT_PIPELINE_PARAMS, minFeaturesFilter: 500, maxFeaturesFilter: 400 };
    expect(pipelineSettingProblems(swapped).maxFeaturesFilter).toBe('Must be larger than Min detected genes (500).');
    expect(pipelineSettingProblems(swapped).minFeaturesFilter).toBe('Must be smaller than Max detected genes (400).');
    expect(pipelineSettingProblems({ ...swapped, maxPercentMt: -1, applyQcFilter: false })).toEqual({});
  });

  it('keeps clustering and UMAP within the PCA components', () => {
    const problems = pipelineSettingProblems({ ...DEFAULT_SEURAT_PIPELINE_PARAMS, pcaDims: 20, clusterDims: 30, umapDims: 20 });
    expect(problems.clusterDims).toBe('Use at most 20, the number of principal components.');
    expect(problems.umapDims).toBeUndefined();
  });

  it('ignores the scale factor under SCTransform', () => {
    expect(pipelineSettingProblems({ ...DEFAULT_SEURAT_PIPELINE_PARAMS, scaleFactor: 0, normalizationMethod: 'SCTransform' })).toEqual({});
  });
});

describe('SeuratPipelineSettings problems', () => {
  it('shows the message under the field and marks it invalid', () => {
    const params = { ...DEFAULT_SEURAT_PIPELINE_PARAMS, minCells: -5 };
    render(<SeuratPipelineSettings params={params} setParams={() => {}} controls={SEURAT_NUMERIC_CONTROLS}
      problems={pipelineSettingProblems(params)} />);
    const input = screen.getByRole('spinbutton', { name: /Min cells per gene/ });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Use a number from 0 to 10,000.');
  });
});
