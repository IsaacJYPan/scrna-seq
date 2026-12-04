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

  it('offers a section picker when the result holds several tissue images', async () => {
    const callApi = vi.fn(async (url) => ({ result: {
      exists: true, reduction: 'spatial', n_cells: 1, n_points: 1, sampled: false,
      images: ['s1_Left', 's2_Right'], settings: { image: url.includes('s2_Right') ? 's2_Right' : 's1_Left' },
      trace_data: [{ name: 'Cluster 0', x: [1], y: [1] }, { name: 'Cluster 1', x: [], y: [] }],
    } }));
    render(<TissueMap {...props(callApi)} />);
    const picker = await screen.findByRole('combobox', { name: 'Section' });
    // A group with no spots in this section keeps its colour slot but is not listed.
    expect(screen.queryByText('Cluster 1')).not.toBeInTheDocument();
    expect(picker).toHaveValue('s1_Left');
    fireEvent.change(picker, { target: { value: 's2_Right' } });
    await waitFor(() => expect(callApi.mock.calls.at(-1)[0]).toBe('/reduction-results?reduction=spatial&image=s2_Right'));
    expect(await screen.findByRole('combobox', { name: 'Section' })).toHaveValue('s2_Right');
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
