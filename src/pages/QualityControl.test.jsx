import React from 'react';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { plotSpy } = vi.hoisted(() => ({ plotSpy: vi.fn() }));
// The shared plot wrapper is covered separately; keep this page test focused
// on QC behavior without a real canvas in jsdom.
vi.mock('../components/Plot', () => ({
  default: props => { plotSpy(props); return <div data-testid="plot-stub" />; },
  getPlotHoverStyle: theme => ({ theme }),
}));

import QualityControl, { qcValues } from './QualityControl';

const datasetInfo = { id: 'ao_abc123', projectId: 'proj_1', name: 'PBMC 3k', ownerUserId: 7 };

function baseProps(overrides = {}) {
  return {
    callApi: vi.fn(async () => ({ error: 'no object loaded' })),
    datasetInfo,
    currentProvId: null,
    openProvenance: vi.fn(),
    pipelineState: {},
    theme: 'dark',
    rSessionId: 'sess-1',
    userEmail: 'user@example.com',
    userId: 7,
    objectId: 'ao_abc123',
    currentWs: {
      selectedProjectId: 'proj_1',
      projects: [{ id: 'proj_1', role: 'owner' }],
    },
    sessionReady: true,
    ...overrides,
  };
}

describe('QualityControl', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('previews edits without presenting the dataset size as a saved result', async () => {
    const callApi = vi.fn(async () => ({ percent_mt: [1, 5], nFeature_RNA: [900, 850], nCount_RNA: [2000, 1500], n_cells: 2 }));
    render(<QualityControl {...baseProps({ callApi, objectId: 'qc_preview', pipelineState: { qc: true } })} />);
    const cutoff = await screen.findByLabelText('Most mitochondrial RNA (%)');
    fireEvent.change(cutoff, { target: { value: '5' } });
    expect(await screen.findByText('1 of 2 cells pass (50.0%)')).toBeVisible();
    expect(screen.getByText('Cells in dataset')).toBeVisible();
    fireEvent.change(cutoff, { target: { value: '8' } });
    expect(screen.getByText('2 of 2 cells pass (100.0%)')).toBeVisible();
    fireEvent.change(cutoff, { target: { value: '' } });
    expect(screen.queryByText(/cells pass \(/)).toBeNull();
  });

  it('keeps a sampled preview separate from the saved number', async () => {
    const callApi = vi.fn(async () => ({ percent_mt: [1], nFeature_RNA: [900], nCount_RNA: [2000], sampled: true, n_cells: 9000 }));
    const pipelineState = { qc: true, qcSummary: { post_filter_cells: 7200 } };
    render(<QualityControl {...baseProps({ callApi, objectId: 'qc_sample', pipelineState })} />);
    expect(await screen.findByText('1 of a 1-cell preview pass (100.0%)')).toBeVisible();
    expect(screen.getByText('Cells kept at last filter')).toBeVisible();
  });

  it('renders the QC screen when a dataset is loaded', async () => {
    render(<QualityControl {...baseProps()} />);
    expect(await screen.findByText('Quality control')).toBeInTheDocument();
  });

  it('starts from the thresholds the queued pipeline recorded on the analysis', async () => {
    localStorage.clear();
    const qcThresholds = { mtCutoff: 10, minFeatures: 200, maxFeatures: 6000, minCounts: 0 };
    render(<QualityControl {...baseProps({ objectId: 'ao_recorded', pipelineState: { qc: true, qcThresholds } })} />);
    await waitFor(() => expect(screen.getByLabelText('Most genes')).toHaveValue(6000));
    expect(screen.getByLabelText('Most mitochondrial RNA (%)')).toHaveValue(10);
    expect(screen.getByText(/filtered at: mitochondrial RNA ≤ 10% · genes 200–6000/)).toBeInTheDocument();
  });

  it('starts from the same thresholds as the pipeline form', async () => {
    localStorage.clear();
    render(<QualityControl {...baseProps({ objectId: 'ao_defaults' })} />);
    expect(await screen.findByLabelText('Most genes')).toHaveValue(6000);
    expect(screen.getByLabelText('Fewest genes')).toHaveValue(200);
    expect(screen.getByLabelText('Most mitochondrial RNA (%)')).toHaveValue(20);
  });

  it('keeps the tutorial limits for the PBMC 3k tutorial', async () => {
    localStorage.clear();
    render(<QualityControl {...baseProps({ objectId: 'ao_tutorial', datasetInfo: { ...datasetInfo, source: 'pbmc3k_demo' } })} />);
    expect(await screen.findByLabelText('Most genes')).toHaveValue(2500);
    expect(screen.getByLabelText('Most mitochondrial RNA (%)')).toHaveValue(5);
  });

  // Regression: a filter that keeps one cell returned bare numbers, not lists,
  // and the page crashed ("This page stopped working").
  it('treats single values as one-cell lists', () => {
    expect(qcValues(4.2)).toEqual([4.2]);
    expect(qcValues([1, 2])).toEqual([1, 2]);
    expect(qcValues(undefined)).toEqual([]);
  });

  it('shows the QC page for a one-cell result', async () => {
    localStorage.clear();
    const callApi = vi.fn(async (path) => (String(path).includes('distributions')
      ? { percent_mt: 0.5, nFeature_RNA: 900, nCount_RNA: 2000, n_cells: 1, n_values: 1, sampled: false }
      : { error: 'no object loaded' }));
    render(<QualityControl {...baseProps({ callApi, objectId: 'ao_one_cell' })} />);
    expect(await screen.findByText('Quality control')).toBeInTheDocument();
    await waitFor(() => expect(callApi).toHaveBeenCalled());
    expect(screen.queryByText(/stopped working/i)).not.toBeInTheDocument();
  });

  // Regression: hooks (usePipelineStep + the jitter useMemo calls) must run on
  // every render. If datasetInfo becomes null while the page is mounted (logout,
  // project switch, cleared selection) an early return placed before those hooks
  // would change the hook count and throw "Rendered fewer hooks than expected".
  it('does not crash when datasetInfo toggles to null on a mounted page', async () => {
    const { rerender } = render(<QualityControl {...baseProps()} />);
    await screen.findByText('Quality control');

    expect(() => {
      rerender(<QualityControl {...baseProps({ datasetInfo: null })} />);
    }).not.toThrow();

    expect(screen.getByText('No dataset open')).toBeInTheDocument();
  });

  it('starts a new distribution request on session change and ignores the old response', async () => {
    let resolveOldSession;
    const oldSession = new Promise(resolve => { resolveOldSession = resolve; });
    const callApi = vi.fn()
      .mockReturnValueOnce(oldSession)
      .mockResolvedValue({ percent_mt: [9], nFeature_RNA: [900], nCount_RNA: [9000] });
    const props = baseProps({ callApi });
    const { rerender } = render(<QualityControl {...props} />);

    await waitFor(() => expect(callApi).toHaveBeenCalledTimes(1));
    rerender(<QualityControl {...props} rSessionId="sess-2" />);
    await waitFor(() => expect(callApi).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(plotSpy.mock.calls.at(-1)?.[0].data[1].y).toEqual([9]));

    resolveOldSession({ percent_mt: [1], nFeature_RNA: [100], nCount_RNA: [1000] });
    await waitFor(() => expect(plotSpy.mock.calls.at(-1)?.[0].data[1].y).toEqual([9]));
    expect(screen.queryByText(/Measuring cell quality/)).not.toBeInTheDocument();
  });

  it('blocks impossible filter ranges before calling the analysis endpoint', async () => {
    const callApi = vi.fn(async () => ({ percent_mt: [1], nFeature_RNA: [100], nCount_RNA: [200] }));
    render(<QualityControl {...baseProps({ callApi })} />);
    await screen.findByText('Quality control');
    fireEvent.change(screen.getByLabelText('Fewest genes'), { target: { value: '6000' } });
    fireEvent.change(screen.getByLabelText('Most genes'), { target: { value: '5000' } });
    expect(screen.getByText(/Most genes must be/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Filter cells$/i })).toBeDisabled();
    expect(callApi).toHaveBeenCalledTimes(1);
  });

  it('presents viewers with read-only filtering controls', async () => {
    const callApi = vi.fn(async () => ({ percent_mt: [1], nFeature_RNA: [100], nCount_RNA: [200] }));
    render(<QualityControl {...baseProps({
      callApi,
      currentWs: { selectedProjectId: 'proj_1', projects: [{ id: 'proj_1', role: 'viewer' }] },
    })} />);

    expect(await screen.findByText(/Read-only project view/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Filter cells$/i })).toBeDisabled();
    expect(screen.getByLabelText('Most mitochondrial RNA (%)')).toBeDisabled();
    expect(screen.getByText(/Detailed distributions and plots stay private/i)).toBeInTheDocument();
    expect(screen.queryByText(/QC distribution data is unavailable/i)).not.toBeInTheDocument();
    expect(callApi).not.toHaveBeenCalled();
  });

  it('hovers the visible QC cells with concise metrics and no invisible helper trace', async () => {
    const callApi = vi.fn(async () => ({ percent_mt: [1.25, 2], nFeature_RNA: [100, 250], nCount_RNA: [500, 750] }));
    render(<QualityControl {...baseProps({ callApi, theme: 'light' })} />);
    await screen.findByText('Quality control');

    await screen.findByTestId('plot-stub');
    let plot = plotSpy.mock.calls.at(-1)[0];
    expect(plot.data).toHaveLength(2); // violin plus the visible per-cell marks
    expect(plot.data[1].y).toEqual([1.25, 2]);
    expect(plot.data[1].hovertemplate).toBe('<b>Mitochondrial RNA: %{y:.2f}%</b><extra></extra>');
    expect(plot.layout.hoverdistance).toBe(30);
    expect(plot.layout.hoverlabel).toEqual({ theme: 'light' });

    fireEvent.click(screen.getByRole('button', { name: 'Detected genes' }));
    plot = plotSpy.mock.calls.at(-1)[0];
    expect(plot.data[1].hovertemplate).toBe('<b>Genes detected: %{y:,.0f}</b><extra></extra>');

    fireEvent.click(screen.getByRole('button', { name: 'Compare two measures' }));
    plot = plotSpy.mock.calls.at(-1)[0];
    expect(plot.data[0].hovertemplate).toBe('RNA counts: %{x:,.0f}<br>Mitochondrial RNA: %{y:.2f}%<extra></extra>');
  });

  it('combines all cutoffs per sample before filtering and labels sampled counts', async () => {
    const callApi = vi.fn(async () => ({
      percent_mt: [1, 20, 1, 1], nFeature_RNA: [200, 100, 500, 600], nCount_RNA: [500, 800, 700, 600],
      sample_id: ['A', 'A', 'B', 'B'], n_cells: 6000, sampled: true,
    }));
    render(<QualityControl {...baseProps({ callApi, objectId: 'qc_combined' })} />);
    const table = within(await screen.findByRole('table', { name: 'Proposed retention by sample' }));
    expect(screen.getByText(/Preview cells only/)).toBeVisible();
    expect(table.getByRole('row', { name: /^A / })).toHaveTextContent('0%');
    expect(table.getByRole('row', { name: /^B / })).toHaveTextContent('100%');
    fireEvent.change(screen.getByLabelText('Fewest RNA counts'), { target: { value: '600' } });
    expect(table.getByRole('row', { name: /^B / })).toHaveTextContent('50%');
    expect(callApi).toHaveBeenCalledTimes(1);
  });

  it('splits the QC violins by sample when the object has samples', async () => {
    const callApi = vi.fn(async () => ({
      percent_mt: [1, 2, 3, 12], nFeature_RNA: [300, 400, 500, 600], nCount_RNA: [900, 800, 700, 600],
      sample_id: ['ctrl_2', 'ctrl_10', 'ctrl_2', 'ctrl_10'], n_cells: 4,
    }));
    localStorage.clear();
    render(<QualityControl {...baseProps({ callApi, theme: 'light', objectId: 'ao_samples' })} />);
    await screen.findByTestId('plot-stub');
    fireEvent.change(screen.getByLabelText('Most mitochondrial RNA (%)'), { target: { value: '5' } });
    expect(plotSpy.mock.calls.at(-1)[0].data).toHaveLength(2);
    fireEvent.click(await screen.findByLabelText('Split by sample (2)'));
    const plot = plotSpy.mock.calls.at(-1)[0];
    const violins = plot.data.filter(trace => trace.type === 'violin');
    expect(violins.map(trace => trace.name)).toEqual(['ctrl_2', 'ctrl_10']);
    expect(violins[0].y).toEqual([1, 3]);
    expect(plot.layout.xaxis.ticktext).toEqual(['ctrl_2', 'ctrl_10']);
    expect(plot.layout.shapes[0].x1).toBe(1.5);
    // A 5% cutoff removes one of ctrl_10's two cells.
    const table = within(screen.getByRole('table', { name: 'Selected measure by sample' }));
    const row = table.getByRole('cell', { name: 'ctrl_10' }).closest('tr');
    expect(row).toHaveTextContent('50%');
  });

  it('keeps the QC summary compact and explains thresholds in user-facing terms', async () => {
    const callApi = vi.fn(async () => ({ percent_mt: [4.1], nFeature_RNA: [1500], nCount_RNA: [4700] }));
    render(<QualityControl {...baseProps({
      callApi,
      pipelineState: { qc: true, qcSummary: { pre_filter_cells: 2600, post_filter_cells: 2300, removed_mt: 100, removed_features: 200, removed_counts: 50, median_mt: 4.2, message: 'Filtering complete.', per_sample: [{ name: 'A', before: 1300, after: 1250 }, { name: 'B', before: 1300, after: 1050 }, { name: 'C', before: 200, after: 40 }] } },
    })} />);

    expect(await screen.findByText('Filtering done')).toBeInTheDocument();
    expect(screen.getByText('2,300')).toBeInTheDocument();
    // The reasons overlap, so the total comes from the cell counts, not their sum.
    expect(screen.getByText(/Removed 300 cells\. Failed high mitochondrial RNA: 100 · too few or too many genes: 200 · too few RNA counts: 50 \(a cell can fail more than one\)/)).toBeInTheDocument();
    // A sample that kept far fewer cells than the others is flagged and shown.
    expect(screen.getByRole('cell', { name: 'C (much lower than the others)' })).toBeVisible();
    expect(screen.queryByText(/nFeature_RNA lower bound/)).not.toBeInTheDocument();
    expect(screen.getByText(/Keep cells strictly between gene limits/)).toBeVisible();
  });
});
