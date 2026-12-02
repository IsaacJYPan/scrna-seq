import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComparisonForm } from './StudyDesignForms';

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
    expect(paired).toHaveAccessibleDescription(/needs Independent donors as the replication unit/);
  });

  it('says what pairing means for donors', () => {
    renderForm('donor');
    const paired = screen.getByRole('checkbox', { name: 'Paired by donor' });
    expect(paired).toBeEnabled();
    expect(paired).toHaveAccessibleDescription(/each donor gave a sample in every condition/);
  });
});
