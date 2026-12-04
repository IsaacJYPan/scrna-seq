import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { plotRenderSpy } = vi.hoisted(() => ({ plotRenderSpy: vi.fn() }));
vi.mock('../components/Plot', () => ({
  default: ({ data = [], layout }) => { plotRenderSpy(data, layout); return <div data-testid="plot-stub" />; },
  supportsWebGL: () => false,
  getPlotHoverStyle: theme => ({ theme }),
}));

import TissueMap from './TissueMap';

const props = (callApi) => ({ callApi, datasetInfo: { id: 'ao_1' }, sessionReady: true, rSessionId: 'r1',
  userEmail: 'a@example.org', objectId: 'ao_1', theme: 'light', setActiveTab: vi.fn() });

describe('TissueMap', () => {
  it('draws spots on a slide-oriented axis and colours them by group', async () => {
    const callApi = vi.fn(async (url) => ({ result: {
      exists: true, reduction: 'spatial', n_cells: 3, n_points: 3, sampled: false,
      group_by_options: ['seurat_clusters', 'sample'],
      trace_data: [{ name: 'Cluster 1', x: [10], y: [20] }, { name: 'Cluster 0', x: [1, 2], y: [3, 4] }],
      url,
    } }));
    render(<TissueMap {...props(callApi)} />);
    expect(await screen.findByText('Cluster 0')).toBeInTheDocument();
    expect(callApi.mock.calls[0][0]).toBe('/reduction-results?reduction=spatial');
    const [traces, layout] = plotRenderSpy.mock.calls.at(-1);
    expect(layout.yaxis).toMatchObject({ autorange: 'reversed', scaleanchor: 'x' });
    expect(traces[0].x).toHaveLength(3);
    expect(screen.getByText('3 spots')).toBeInTheDocument();
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'sample' } });
    await waitFor(() => expect(callApi.mock.calls.at(-1)[0]).toBe('/reduction-results?reduction=spatial&group_by=sample'));
  });

  it('explains how to get a tissue map when the analysis has no image', async () => {
    const callApi = vi.fn(async () => ({ result: { exists: false, reduction: 'spatial' } }));
    const view = props(callApi);
    render(<TissueMap {...view} />);
    expect(await screen.findByText(/has no tissue image/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Pipelines' }));
    expect(view.setActiveTab).toHaveBeenCalledWith('pipeline-manager');
  });
});
