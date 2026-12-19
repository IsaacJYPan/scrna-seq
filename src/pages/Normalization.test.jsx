import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Normalization, { savedNormalizationText } from './Normalization';

describe('savedNormalizationText', () => {
  it('names the saved method and gene count', () => {
    expect(savedNormalizationText({ method: 'LogNormalize', nVariable: 2000 }))
      .toBe('This dataset is already normalized with log normalize, keeping the 2,000 genes that vary most.');
    expect(savedNormalizationText({ method: 'SCTransform', nVariable: null }))
      .toBe('This dataset is already normalized with SCTransform.');
  });

  it('falls back when the server did not report the settings', () => {
    expect(savedNormalizationText(null)).toBe('This dataset is already normalized.');
  });
});

it('displays the last result while editing the next normalization', async () => {
  const callApi = vi.fn(async () => ({
    result: { method: 'LogNormalize', scale_factor: 10000, n_variable_features: 2000 },
    provenance: { id: 'norm' },
  }));
  render(<Normalization datasetInfo={{ id: 'norm' }} pipelineState={{ qc: true }} sessionReady
    userEmail="norm@test.local" objectId="norm" callApi={callApi} />);
  await screen.findByText('Last normalization');
  fireEvent.change(screen.getByLabelText('Genes that vary most'), { target: { value: '3000' } });
  expect(screen.getByText('2,000')).toBeVisible();
  expect(callApi).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Run again' }));
  await waitFor(() => expect(callApi.mock.calls[1][0]).toContain('nfeatures=3000'));
});
