import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StudyColumnsSetup, { guessColumn, sampleRowsFrom } from './StudyColumnsSetup';

describe('StudyColumnsSetup', () => {
  it('guesses the usual condition and sample columns', () => {
    const columns = ['seurat_clusters', 'treatment', 'sample_id'];
    expect(guessColumn(columns, /^(condition|treatment)$/i)).toBe('treatment');
    expect(guessColumn(columns, /^(sample_id)$/i, 'sample_id')).toBe('');
  });

  it('reads one row per sample and flags samples spanning conditions', () => {
    expect(sampleRowsFrom({ values: [
      { value: 'S1', label: 'ctrl', count: 10, label_count: 1 },
      { value: 'S2', label: 'stim', count: 5, label_count: 2 },
      { value: '', count: 3 },
    ] })).toEqual([
      { name: 'S1', conditionName: 'ctrl', cells: 10, mixed: false },
      { name: 'S2', conditionName: 'stim', cells: 5, mixed: true },
    ]);
  });

  it('previews the samples and hands them over', async () => {
    const callApi = vi.fn(async () => ({ values: [
      { value: 'C1', label: 'control', count: 100, label_count: 1 },
      { value: 'C2', label: 'control', count: 90, label_count: 1 },
      { value: 'T1', label: 'treated', count: 80, label_count: 1 },
      { value: 'T2', label: 'treated', count: 70, label_count: 1 },
    ] }));
    const onApply = vi.fn();
    render(<StudyColumnsSetup columns={['condition', 'sample', 'seurat_clusters']} callApi={callApi}
      objectKey="ao_1" onApply={onApply} />);

    expect(await screen.findByText('4 samples in 2 conditions.')).toBeInTheDocument();
    expect(callApi.mock.calls[0][0]).toBe('/meta-values?column=sample&by=condition');
    fireEvent.click(screen.getByRole('button', { name: 'Use these samples' }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
      sampleColumn: 'sample', conditionColumn: 'condition',
      samples: expect.arrayContaining([{ name: 'T2', conditionName: 'treated' }]),
    }));
  });

  it('says when the chosen columns are already in use', async () => {
    const callApi = vi.fn(async () => ({ values: [{ value: 'A', label: 'x', count: 1 }] }));
    render(<StudyColumnsSetup columns={['condition', 'sample']} callApi={callApi} objectKey="ao_1"
      onApply={() => {}} appliedColumn="sample" />);
    expect(await screen.findByText(/Saved\. Cells are mapped to samples by sample/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use these samples' })).not.toBeInTheDocument();
  });
});
