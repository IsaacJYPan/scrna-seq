import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import GeneComparison, { groupExpression } from './GeneComparison';

it('aligns groups by name and includes zeros without pairing sampled cells', async () => {
  const data = { expression: [0, 4, 1], clusters: ['A', 'A', 'B'], sampled: true };
  const callApi = vi.fn(async () => ({ gene: 'LYZ', expression: [0, 4], clusters: ['B', 'A'] }));
  render(<GeneComparison data={data} gene="CD3E" callApi={callApi} />);
  fireEvent.click(screen.getByText('Group statistics and gene ratios'));
  fireEvent.change(screen.getByLabelText('Denominator gene'), { target: { value: 'LYZ' } });
  fireEvent.click(screen.getByText('Compare means'));
  expect(await screen.findByText('Ratio')).toBeVisible();
  expect(screen.getByText(/Samples may differ/)).toBeVisible();
  expect(within(screen.getByText('A').closest('tr')).getByText('0.5')).toBeVisible();
  expect(within(screen.getByText('B').closest('tr')).getByText('—')).toBeVisible();
});

it('rejects mismatched expression vectors and skips missing measurements', () => {
  expect(groupExpression({ expression: [1, 2], clusters: ['A'] }).size).toBe(0);
  expect(groupExpression({ expression: [null, 0], clusters: ['B', 'B'] }).get('B').count).toBe(1);
});
