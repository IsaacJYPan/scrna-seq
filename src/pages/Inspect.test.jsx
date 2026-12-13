import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import Inspect from './Inspect';

function objectInfo() {
  return {
    n_cells: 120,
    n_features: 800,
    assays: ['RNA'],
    active_assay: 'RNA',
    reductions: [],
    identities: [],
    meta_cols: [
      { name: 'sample', type: 'categorical', n_unique: 2 },
    ],
  };
}

describe('Inspect deployment policy', () => {
  it('shows available per-cell measurements without converting missing values to zero', async () => {
    const callApi = vi.fn(async () => ({ ...objectInfo(), n_meta_columns: 250, meta_cols: [
      { name: 'nCount_RNA', min: 0, mean: 202.25, max: 988 },
      { name: 'percent.mt', min: null, mean: 4.25, max: 12 },
    ] }));
    render(<Inspect obj={{ id: 'ao_review' }} globalTab="inspect" callApi={callApi} />);
    const table = await screen.findByRole('table', { name: 'Per-cell measurements' });
    expect(within(table).getByText('202.25')).toBeVisible();
    expect(within(table).getByText('0')).toBeVisible();
    expect(within(table).getByText('—')).toBeVisible();
    expect(screen.getByText('250')).toBeVisible();
    expect(callApi).toHaveBeenCalledTimes(1);
  });
  it('keeps the metadata filter mounted when returning from another app tab and refreshing', async () => {
    let completeRefresh;
    const callApi = vi.fn().mockResolvedValueOnce(objectInfo()).mockImplementationOnce(() => new Promise(resolve => { completeRefresh = resolve; }));
    const props = { obj: { id: 'ao_review', name: 'Metadata review' }, callApi, workspaceObjects: [] };
    const view = render(<Inspect {...props} globalTab="inspect" />);
    await screen.findByRole('region', { name: 'Dataset summary' });
    fireEvent.click(screen.getByRole('button', { name: 'Cell information', exact: true }));
    fireEvent.change(screen.getByPlaceholderText('Find a column…'), { target: { value: 'sample' } });
    view.rerender(<Inspect {...props} globalTab="qc" />);
    view.rerender(<Inspect {...props} globalTab="inspect" />);
    expect(screen.getByPlaceholderText('Find a column…')).toHaveValue('sample');
    await act(async () => completeRefresh(objectInfo()));
    expect(screen.getByPlaceholderText('Find a column…')).toHaveValue('sample');
  });
  it('omits production-blocked CSV import and live subsetting while keeping bounded mapping', async () => {
    const callApi = vi.fn(async (endpoint) => {
      if (endpoint === '/object-info') return objectInfo();
      return { values: [] };
    });
    render(
      <Inspect
        obj={{ id: 'ao_policy1', name: 'Policy object' }}
        globalTab="inspect"
        workspaceObjects={[]}
        callApi={callApi}
        deploymentPolicy={{ legacyLiveMutationToolsEnabled: false }}
      />
    );

    await waitFor(() => expect(callApi).toHaveBeenCalledWith('/object-info', {}, { useCache: false }));
    expect(screen.queryByRole('button', { name: 'Subset' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Subsetting is disabled in this deployment/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cell information' }));
    expect(screen.queryByText(/Subsetting is disabled in this deployment/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add labels' }));
    expect(await screen.findByLabelText('Start from')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import CSV' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Click to select CSV/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/not available in this deployment/i)).not.toBeInTheDocument();
  });

  it('shows a calm dataset summary with primary dimensions and grouped secondary details', async () => {
    const callApi = vi.fn(async endpoint => endpoint === '/object-info' ? objectInfo() : { values: [] });
    render(
      <Inspect
        obj={{ id: 'ao_summary', name: 'Policy object' }}
        globalTab="inspect"
        workspaceObjects={[]}
        callApi={callApi}
        deploymentPolicy={{ legacyLiveMutationToolsEnabled: false }}
      />
    );

    expect(await screen.findByRole('heading', { name: 'Inspect' })).toBeVisible();
    const summary = screen.getByRole('region', { name: 'Dataset summary' });
    expect(within(summary).getByText('Cells')).toBeVisible();
    expect(within(summary).getByText('120')).toBeVisible();
    expect(within(summary).getByText('Genes measured')).toBeVisible();
    expect(within(summary).getByText('800')).toBeVisible();
    expect(within(summary).getByText('Cell information columns')).toBeVisible();
    expect(within(summary).getByText('1')).toBeVisible();
    expect(screen.queryByText('ANALYSIS DETAILS')).not.toBeInTheDocument();
  });

  it('shows only a selected CSV filename, never its local path', async () => {
    window.electronAPI = {
      openDataFileDialog: vi.fn(async () => 'C:\\private-data\\donor-metadata.tsv'),
    };
    const callApi = vi.fn(async (endpoint) => {
      if (endpoint === '/object-info') return objectInfo();
      return { values: [] };
    });
    const { container } = render(
      <Inspect
        obj={{ id: 'ao_policy1', name: 'Policy object' }}
        globalTab="inspect"
        workspaceObjects={[]}
        callApi={callApi}
        deploymentPolicy={{ legacyLiveMutationToolsEnabled: true }}
      />
    );

    await waitFor(() => expect(callApi).toHaveBeenCalledWith('/object-info', {}, { useCache: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Add labels' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import a table' }));
    fireEvent.click(await screen.findByText(/Click to select CSV/i));
    expect(await screen.findByText('donor-metadata.tsv')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/C:\\private-data|private-data/i);
    delete window.electronAPI;
  });
});
