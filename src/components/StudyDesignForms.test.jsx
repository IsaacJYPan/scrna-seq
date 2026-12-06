import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComparisonForm, SavedContrasts, comparisonName, isEarlierVersion } from './StudyDesignForms';

const selectIds = { numeratorCondition: 'n', denominatorCondition: 'd', replicationUnit: 'u' };
const base = { name: 'stim vs control', numeratorConditionId: '', denominatorConditionId: '', cellTypeColumn: 'cell_type', paired: false };

function renderForm(unitOfReplication) {
  render(<ComparisonForm contrast={{ ...base, unitOfReplication }} setContrast={vi.fn()} conditions={[]}
    selectIds={selectIds} busy={false} objectId="ao_1" onSubmit={vi.fn()} />);
}

describe('ComparisonForm', () => {
  it('says why pairing is off for independent samples', () => {
    renderForm('sample');
    const paired = screen.getByRole('checkbox', { name: 'Paired by donor' });
    expect(paired).toBeDisabled();
    expect(paired).toHaveAccessibleDescription(/needs Independent donors/);
  });

  it('says what pairing means for donors', () => {
    renderForm('donor');
    const paired = screen.getByRole('checkbox', { name: 'Paired by donor' });
    expect(paired).toBeEnabled();
    expect(paired).toHaveAccessibleDescription(/each donor gave a sample in every condition/);
  });

  it('adds batch to the model when samples have batches', () => {
    const setContrast = vi.fn();
    const { rerender } = render(<ComparisonForm contrast={{ ...base, unitOfReplication: 'sample', covariates: [] }}
      setContrast={setContrast} conditions={[]} selectIds={selectIds} busy={false} objectId="ao_1" onSubmit={vi.fn()} />);
    expect(screen.getByRole('checkbox', { name: 'Adjust for batch' })).toBeDisabled();
    rerender(<ComparisonForm contrast={{ ...base, unitOfReplication: 'sample', covariates: [] }} batchesKnown
      setContrast={setContrast} conditions={[]} selectIds={selectIds} busy={false} objectId="ao_1" onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Adjust for batch' }));
    expect(setContrast).toHaveBeenCalledWith(expect.objectContaining({ covariates: ['batch'] }));
    rerender(<ComparisonForm contrast={{ ...base, unitOfReplication: 'sample', covariates: ['batch'] }} batchesKnown
      setContrast={setContrast} conditions={[]} selectIds={selectIds} busy={false} objectId="ao_1" onSubmit={vi.fn()} />);
    expect(screen.getByText('~ batch + condition')).toBeInTheDocument();
  });

  it('tests every condition at once against the reference when asked', () => {
    const conditions = [{ id: 'c', name: 'control' }, { id: 'l', name: 'low' }, { id: 'h', name: 'high' }];
    const overall = { ...base, name: '', unitOfReplication: 'sample', covariates: [], testKind: 'overall', denominatorConditionId: 'c' };
    const setContrast = vi.fn();
    render(<ComparisonForm contrast={overall} setContrast={setContrast} conditions={conditions}
      selectIds={{ ...selectIds, testKind: 't' }} busy={false} objectId="ao_1" onSubmit={vi.fn()} />);
    expect(screen.queryByLabelText('Compare')).toBeNull();
    expect(screen.getByLabelText('low')).toBeChecked();
    expect(screen.getByLabelText('high')).toBeChecked();
    expect(screen.getByText(/joint F-test/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save comparison' })).not.toBeDisabled();
    expect(comparisonName(overall, conditions)).toBe('low, high vs control (overall)');
    fireEvent.click(screen.getByLabelText('high'));
    expect(setContrast).toHaveBeenCalledWith(expect.objectContaining({ conditionIds: ['l'] }));
  });

  it('offers the overall test only with three or more conditions', () => {
    const two = [{ id: 'c', name: 'control' }, { id: 's', name: 'stim' }];
    render(<ComparisonForm contrast={{ ...base, unitOfReplication: 'sample', covariates: [] }} setContrast={vi.fn()} conditions={two}
      selectIds={{ ...selectIds, testKind: 't' }} busy={false} objectId="ao_1" onSubmit={vi.fn()} />);
    expect(screen.getByLabelText('Test')).toBeDisabled();
    expect(screen.getByText('An overall test needs three or more conditions.')).toBeTruthy();
  });
});

describe('saved comparisons and the version they run on', () => {
  const contrast = {
    id: 'c1', name: 'stim vs ctrl', status: 'valid', analysisObjectId: 'v1',
    numeratorConditionId: 'a', denominatorConditionId: 'b', cellTypeColumn: 'cell_type', testKind: 'pairwise',
  };
  const parentById = { v3: 'v2', v2: 'v1' };

  it('knows when a version is an earlier one the open version continues from', () => {
    expect(isEarlierVersion('v1', 'v3', parentById)).toBe(true);
    expect(isEarlierVersion('v3', 'v1', parentById)).toBe(false);
    expect(isEarlierVersion('v1', 'v1', parentById)).toBe(false);
    expect(isEarlierVersion('other', 'v3', parentById)).toBe(false);
    expect(isEarlierVersion('x', 'v3', { v3: 'v3' })).toBe(false);
  });

  it('warns and offers the open version when the comparison runs on an earlier one', () => {
    const moveToCurrent = vi.fn();
    render(<SavedContrasts contrasts={[contrast]} canWriteStudyDesign busy="" runContrast={vi.fn()}
      currentObjectId="v3" parentById={parentById} moveToCurrent={moveToCurrent}
      versionNames={{ v1: 'Clustered', v3: 'Labelled' }} />);
    expect(screen.getByRole('status').textContent).toMatch(/earlier saved version \(Clustered\)/);
    fireEvent.click(screen.getByRole('button', { name: 'Run on the open version instead' }));
    expect(moveToCurrent).toHaveBeenCalledWith(contrast);
  });

  it('will not run on the open version when it lacks the grouping column', () => {
    const onRun = vi.fn();
    const props = { contrasts: [{ ...contrast, analysisObjectId: 'v3' }], canWriteStudyDesign: true, busy: '', runContrast: onRun, currentObjectId: 'v3' };
    const { rerender } = render(<SavedContrasts {...props} currentColumns={['orig.ident', 'seurat_clusters']} />);
    expect(screen.getByRole('button', { name: 'Run comparison' }).disabled).toBe(true);
    expect(screen.getByText(/no cell type column/)).toBeTruthy();
    rerender(<SavedContrasts {...props} currentColumns={['orig.ident', 'cell_type']} />);
    expect(screen.getByRole('button', { name: 'Run comparison' }).disabled).toBe(false);
    rerender(<SavedContrasts {...props} currentColumns={null} />);
    expect(screen.getByRole('button', { name: 'Run comparison' }).disabled).toBe(false);
  });
});
