import React, { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SeuratPipelineSettings from './SeuratPipelineSettings';
import { DEFAULT_SEURAT_PIPELINE_PARAMS, SEURAT_NUMERIC_CONTROLS, pipelineSettingProblems } from './seuratPipelinePanelModel';

function Harness() {
  const [params, setParams] = useState({ ...DEFAULT_SEURAT_PIPELINE_PARAMS });
  return <SeuratPipelineSettings params={params} setParams={setParams} controls={SEURAT_NUMERIC_CONTROLS} problems={pipelineSettingProblems(params)} />;
}

describe('decimal pipeline settings', () => {
  it('turns a typed comma into a decimal point', () => {
    render(<Harness />);
    const resolution = screen.getByLabelText('Resolution');
    fireEvent.change(resolution, { target: { value: '0,5' } });
    expect(resolution).toHaveValue('0.5');
  });

  it('steps with the arrow keys and keeps whole numbers intact', () => {
    render(<Harness />);
    const resolution = screen.getByLabelText('Resolution');
    fireEvent.change(resolution, { target: { value: '9.99' } });
    fireEvent.keyDown(resolution, { key: 'ArrowUp' });
    expect(resolution).toHaveValue('10');
    fireEvent.keyDown(resolution, { key: 'ArrowUp' });
    expect(resolution).toHaveValue('10');
    fireEvent.keyDown(resolution, { key: 'ArrowDown' });
    expect(resolution).toHaveValue('9.99');
  });

  it('flags a seed that is not a whole number', () => {
    expect(pipelineSettingProblems({ ...DEFAULT_SEURAT_PIPELINE_PARAMS, seed: '-1.5' }).seed).toMatch(/whole number/);
    expect(pipelineSettingProblems({ ...DEFAULT_SEURAT_PIPELINE_PARAMS, seed: '7' }).seed).toBeUndefined();
    expect(pipelineSettingProblems({ ...DEFAULT_SEURAT_PIPELINE_PARAMS, seed: null }).seed).toBeUndefined();
  });
});
