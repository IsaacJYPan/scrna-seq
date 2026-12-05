import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StudyColumnsSetup, { guessColumn, guessSampleColumn, sampleRowsFrom } from './StudyColumnsSetup';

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

  it('defaults to orig.ident unless it holds a single value', () => {
    expect(guessSampleColumn(['sample', 'orig.ident'], { sample: 4, 'orig.ident': 4 })).toBe('orig.ident');
    expect(guessSampleColumn(['sample', 'orig.ident'], { sample: 4, 'orig.ident': 1 })).toBe('sample');
    expect(guessSampleColumn(['orig.ident'], { 'orig.ident': 1 })).toBe('orig.ident');
  });

  it('lets each sample be given a condition when no column records it', async () => {
    const callApi = vi.fn(async () => ({ values: [
      { value: 'P1', count: 100 }, { value: 'P2', count: 90 },
    ] }));
    const onApply = vi.fn();
    render(<StudyColumnsSetup columns={['seurat_clusters']} sampleColumns={['orig.ident']}
      levelsByColumn={{ 'orig.ident': 2 }} savedConditionBySample={{ P1: 'healthy' }}
      callApi={callApi} objectKey="ao_1" onApply={onApply} />);

    expect(await screen.findByText(/2 samples in 1 condition/)).toBeInTheDocument();
    expect(callApi.mock.calls[0][0]).toBe('/meta-values?column=orig.ident');
    expect(screen.getByRole('button', { name: 'Use these samples' })).toBeDisabled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Condition for P2' }), { target: { value: 'disease ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use these samples' }));
    expect(onApply).toHaveBeenCalledWith({
      sampleColumn: 'orig.ident', conditionColumn: '',
      samples: [{ name: 'P1', conditionName: 'healthy' }, { name: 'P2', conditionName: 'disease' }],
    });
  });
});
