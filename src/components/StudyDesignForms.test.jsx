import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComparisonForm, comparisonName } from './StudyDesignForms';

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
