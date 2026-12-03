import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import StudyColumnField, { formatLabelMap, parseLabelMap, trimLabelMap } from './StudyColumnField';

const columns = [
  { name: 'nCount_RNA', kind: 'numeric' },
  { name: 'sample_id', kind: 'categorical', nLevels: 2, levels: ['ctrl_1', 'stim_1'] },
  { name: 'condition', kind: 'categorical', nLevels: 2, levels: ['IFNb', 'control'] },
  { name: 'seurat_clusters', kind: 'categorical', nLevels: 3, levels: ['0', '1', '2'] },
];
const schema = {
  'cell-type-column': { type: 'text', pattern: 'column', default: 'cell_type', label: 'Cell type column' },
  'sample-column': { type: 'text', pattern: 'column', default: 'sample_id', label: 'Sample column' },
  'condition-column': { type: 'text', pattern: 'column', default: 'condition', label: 'Condition column' },
  'donor-column': { type: 'text', pattern: 'column', default: '', label: 'Donor column' },
  test: { type: 'text', pattern: 'labels', default: 'disease', label: 'Test condition' },
  reference: { type: 'text', pattern: 'labels', default: 'control', label: 'Reference condition' },
  mapping: { type: 'text', pattern: 'labelMap', default: '0=Cluster 0', label: 'Mapping' },
  'cluster-column': { type: 'text', pattern: 'column', default: 'seurat_clusters', label: 'Cluster column' },
  'label-column': { type: 'text', pattern: 'column', default: 'cell_type', label: 'New label column' },
};

function Harness({ name, initial = {}, cols = columns }) {
  const [fixed, setFixedState] = useState(initial);
  const control = StudyColumnField({ name, spec: schema[name], schema, columns: cols, fixed, setFixed: (k, v) => setFixedState((f) => ({ ...f, [k]: v })) });
  return <div>{control || <span>plain text box</span>}<output data-testid="fixed">{JSON.stringify(fixed)}</output></div>;
}
const fixedNow = () => JSON.parse(screen.getByTestId('fixed').textContent);

describe('study column settings', () => {
  it('offers the input result\'s categorical columns and flags a missing default', () => {
    render(<Harness name="cell-type-column" />);
    const select = screen.getByRole('combobox', { name: 'Cell type column' });
    expect([...select.options].map((o) => o.value)).toEqual(['', 'sample_id', 'condition', 'seurat_clusters']);
    expect(screen.getByText(/no “cell_type” column/)).toBeTruthy();
    fireEvent.change(select, { target: { value: 'seurat_clusters' } });
    expect(fixedNow()).toEqual({ 'cell-type-column': 'seurat_clusters' });
  });

  it('keeps a default column that exists, and an optional column can stay empty', () => {
    render(<Harness name="sample-column" />);
    expect(screen.getByRole('combobox', { name: 'Sample column' }).options[0].textContent).toBe('sample_id (default)');
    render(<Harness name="donor-column" />);
    expect(screen.getByRole('combobox', { name: 'Donor column' }).options[0].textContent).toBe('None');
  });

  it('offers the chosen condition column\'s values for the test condition', () => {
    render(<Harness name="test" />);
    const select = screen.getByRole('combobox', { name: 'Test condition' });
    expect([...select.options].map((o) => o.value)).toEqual(['', 'IFNb']);
    fireEvent.change(select, { target: { value: 'IFNb' } });
    expect(fixedNow()).toEqual({ test: 'IFNb' });
  });

  it('builds a cluster-to-label mapping from one box per cluster', () => {
    render(<Harness name="mapping" />);
    fireEvent.change(screen.getByLabelText('Name for seurat_clusters 2'), { target: { value: 'B cells' } });
    fireEvent.change(screen.getByLabelText('Name for seurat_clusters 0'), { target: { value: 'CD14 Mono' } });
    expect(fixedNow()).toEqual({ mapping: '0=CD14 Mono;2=B cells' });
  });

  it('leaves new-column names and results without recorded columns to the text box', () => {
    render(<Harness name="label-column" />);
    render(<Harness name="cell-type-column" cols={[]} />);
    expect(screen.getAllByText('plain text box')).toHaveLength(2);
  });

  it('round-trips label maps', () => {
    expect(parseLabelMap('0=T cells;3=B (naive)')).toEqual({ 0: 'T cells', 3: 'B (naive)' });
    expect(trimLabelMap(formatLabelMap({ 3: ' B ', 0: 'T', 1: '' }, ['0', '1', '3']))).toBe('0=T;3=B');
  });

  it('keeps the space between words while a name is typed', () => {
    render(<Harness name="mapping" />);
    const box = screen.getByLabelText('Name for seurat_clusters 0');
    for (const text of ['N', 'Naive', 'Naive ', 'Naive C', 'Naive CD4 T']) fireEvent.change(box, { target: { value: text } });
    expect(box.value).toBe('Naive CD4 T');
    expect(fixedNow()).toEqual({ mapping: '0=Naive CD4 T' });
  });
});
