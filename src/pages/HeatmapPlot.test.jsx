import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { plotSpy } = vi.hoisted(() => ({ plotSpy: vi.fn() }));
vi.mock('../components/Plot', () => ({ default: props => { plotSpy(props); return <div data-testid="heatmap-plot" />; },
  getPlotHoverStyle: theme => ({ theme }) }));
vi.mock('../components/FigureSavePanel', () => ({ default: () => null }));

import HeatmapPlot from './HeatmapPlot';

it('labels a heatmap cell with its gene, cluster, and average expression', async () => {
  const callApi = vi.fn(async () => ({ genes: ['CD3E'], clusters: ['0'], z: [[1.234]] }));
  render(<HeatmapPlot datasetInfo={{ id: 'ao_heatmap' }} pipelineState={{ cluster: true }} sessionReady callApi={callApi} theme="dark" />);

  await screen.findByTestId('heatmap-plot');
  const plot = plotSpy.mock.calls.at(-1)[0];
  expect(plot.data[0].hovertemplate).toBe('<b>%{y}</b><br>Cluster: %{x}<br>Average expression: %{customdata:.2f}<br>Compared with other clusters: %{z:.2f}<extra></extra>');
  expect(plot.layout.hoverlabel).toEqual({ theme: 'dark' });
});

describe('scaleRows', () => {
  it('centres each gene on its mean and leaves a flat gene at zero', async () => {
    const { scaleRows } = await import('./HeatmapPlot');
    const [row, flat] = scaleRows([[1, 3, 5], [2, 2, 2]]);
    expect(row).toEqual([-1, 0, 1]);
    expect(flat).toEqual([0, 0, 0]);
  });
});

describe('orderGenesByCluster', () => {
  it('groups genes under the cluster where they are highest, strongest first', async () => {
    const { orderGenesByCluster } = await import('./HeatmapPlot');
    const genes = ['B1', 'A1', 'A2', 'B2'];
    const z = [[0, 2], [1.5, 0], [2, 0], [0, 1]];
    expect(orderGenesByCluster(genes, z).map((i) => genes[i])).toEqual(['A2', 'A1', 'B1', 'B2']);
  });
});
