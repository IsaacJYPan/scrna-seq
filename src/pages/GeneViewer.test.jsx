import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const { plotSpy } = vi.hoisted(() => ({ plotSpy: vi.fn() }));
vi.mock('../components/Plot', () => ({ default: props => { plotSpy(props); return <div data-testid="plot-stub" />; },
  getPlotHoverStyle: theme => ({ theme }) }));
vi.mock('../components/FigureSavePanel', () => ({ default: () => null }));
import GeneViewer from './GeneViewer';

it('uses the shared UMAP prerequisite instead of rendering blank FeaturePlot axes', async () => {
  const callApi = vi.fn(async () => ({
    gene: 'CD3E', expression: [1, 2], clusters: ['0', '1'],
  }));
  render(<GeneViewer datasetInfo={{ id: 'ao_1' }} pipelineState={{ umap: false }} callApi={callApi} />);

  fireEvent.click(screen.getByRole('button', { name: 'CD3E' }));
  fireEvent.click(await screen.findByRole('button', { name: /On the map/i }));

  expect(screen.getByText('UMAP needed first')).toBeInTheDocument();
  expect(screen.getByText(/Run UMAP in the Standard scRNA-seq workflow/i)).toBeInTheDocument();
  expect(screen.queryByTestId('plot-stub')).not.toBeInTheDocument();
});

it('offers UMAP navigation without losing the selected gene or requesting a computation', async () => {
  const onNavigateToUmap = vi.fn();
  const callApi = vi.fn(async () => ({ gene: 'CD3E', expression: [1, 2], clusters: ['0', '1'] }));
  render(<GeneViewer datasetInfo={{ id: 'ao_1' }} pipelineState={{ umap: false }} callApi={callApi} onNavigateToUmap={onNavigateToUmap} />);
  fireEvent.click(screen.getByRole('button', { name: 'CD3E' }));
  fireEvent.click(await screen.findByRole('button', { name: /On the map/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Go to UMAP' }));
  expect(onNavigateToUmap).toHaveBeenCalledOnce();
  expect(screen.getByRole('textbox', { name: 'Find a gene' })).toHaveValue('CD3E');
  expect(callApi).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: /By cluster/i }));
  expect(screen.getByTestId('plot-stub')).toBeInTheDocument();
});

it('can collapse and reopen marker browsing without clearing the search', () => {
  render(<GeneViewer datasetInfo={{ id: 'ao_1' }} pipelineState={{}} callApi={vi.fn()} />);
  const search = screen.getByRole('textbox', { name: 'Find a gene' });
  fireEvent.change(search, { target: { value: 'LYZ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Browse categories' }));
  expect(screen.getByRole('button', { name: 'Hide categories' })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Hide categories' }));
  expect(search).toHaveValue('LYZ');
  expect(screen.queryByText(/common blood-cell markers above/)).toBeNull();
});

it('uses concise expression tooltips for violin and UMAP feature views', async () => {
  const callApi = vi.fn(async () => ({
    gene: 'CD3E', expression: [1.25, 2], clusters: ['0', '1'],
    u1: [0.2, 0.4], u2: [0.5, 0.7],
  }));
  render(<GeneViewer datasetInfo={{ id: 'ao_1' }} pipelineState={{ umap: true }} callApi={callApi} theme="dark" />);
  fireEvent.click(screen.getByRole('button', { name: 'CD3E' }));
  await screen.findByRole('button', { name: /On the map/i });

  const violinData = plotSpy.mock.calls.at(-1)[0].data;
  // Violin statistics are not hoverable; one summary label per cluster is.
  expect(violinData.filter(trace => trace.type === 'violin').every(trace => trace.hoverinfo === 'skip')).toBe(true);
  const summary = violinData.find(trace => trace.type === 'scatter');
  expect(summary.x).toEqual(['0', '1']);
  expect(summary.customdata).toEqual([[1.25, 1.25, 100, 1], [2, 2, 100, 1]]);
  expect(summary.hovertemplate).toBe('<b>Cluster %{x}</b><br>Median %{customdata[0]:.2f} · mean %{customdata[1]:.2f}<br>%{customdata[2]:.0f}% of %{customdata[3]:,} cells express<extra></extra>');
  expect(plotSpy.mock.calls.at(-1)[0].layout.hoverlabel).toEqual({ theme: 'dark' });

  fireEvent.click(screen.getByRole('button', { name: /On the map/i }));
  expect(plotSpy.mock.calls.at(-1)[0].data[0].hovertemplate).toBe('<b>CD3E</b><br>Expression: %{marker.color:.2f}<extra></extra>');
});

it('splits each cluster by condition into grouped violins', async () => {
  const { formatSplitViolinData } = await import('./GeneViewer');
  const traces = formatSplitViolinData({
    expression: [1, 2, 0, 3, 4, 5],
    clusters: ['10', '2', '2', '10', '2', '2'],
    conditions: ['stim', 'ctrl', 'stim', 'ctrl', 'ctrl', 'stim'],
  });
  const violins = traces.filter(trace => trace.type === 'violin');
  expect(violins.filter(trace => trace.showlegend).map(trace => trace.name)).toEqual(['ctrl', 'stim']);
  expect(violins.every(trace => trace.legendgroup === trace.name)).toBe(true);
  const ctrlSummary = traces.find(trace => trace.type === 'scatter' && trace.offsetgroup === 'ctrl');
  expect(ctrlSummary.x).toEqual(['2', '10']);
  expect(ctrlSummary.customdata[0]).toEqual([3, 3, 100, 2]);
  expect(formatSplitViolinData({ expression: [1], clusters: ['0'] })).toEqual([]);
});

it('keeps the existing violin plot while editing the next gene', async () => {
  const callApi = vi.fn(async () => ({ gene: 'CD3E', expression: [1, 2], clusters: ['0', '1'] }));
  render(<GeneViewer datasetInfo={{ id: 'ao_1' }} pipelineState={{}} callApi={callApi} />);
  fireEvent.click(screen.getByRole('button', { name: 'CD3E' }));
  await screen.findByTestId('plot-stub');
  const draws = plotSpy.mock.calls.length;
  fireEvent.change(screen.getByRole('textbox', { name: 'Find a gene' }), { target: { value: 'LYZ' } });
  expect(plotSpy).toHaveBeenCalledTimes(draws);
});

it('draws violins when R sends numeric cluster ids', async () => {
  const { formatViolinData } = await import('./GeneViewer');
  const traces = formatViolinData({ expression: [1, 3, 5], clusters: [0, 0, 1] });
  const summary = traces[traces.length - 1];
  expect(summary.x).toEqual(['0', '1']);
  expect(summary.customdata).toEqual([[2, 2, 100, 2], [5, 5, 100, 1]]);
});
