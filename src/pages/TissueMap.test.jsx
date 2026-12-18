import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { plotRenderSpy, plotSelect } = vi.hoisted(() => ({ plotRenderSpy: vi.fn(), plotSelect: { current: null } }));
vi.mock('../components/Plot', () => ({
  default: ({ data = [], layout, onSelected }) => {
    plotRenderSpy(data, layout);
    if (onSelected) plotSelect.current = onSelected;
    return <div data-testid="plot-stub" />;
  },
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
    expect(callApi.mock.calls.map(call => call[0])).toContain('/reduction-results?reduction=spatial');
    const [traces, layout] = plotRenderSpy.mock.calls.at(-1);
    expect(layout.yaxis).toMatchObject({ autorange: 'reversed', scaleanchor: 'x' });
    expect(traces[0].x).toHaveLength(3);
    expect(screen.getByText('3 spots')).toBeInTheDocument();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Colour by' }), { target: { value: 'sample' } });
    await waitFor(() => expect(callApi.mock.calls.at(-1)[0]).toBe('/reduction-results?reduction=spatial&group_by=sample'));
  });

  it('puts the tissue image behind the spots, and the reader can hide it', async () => {
    const callApi = vi.fn(async (url) => (url.startsWith('/tissue-image')
      ? { result: { exists: true, image: 'slice1', png_base64: 'QUJD', width: 11628, height: 11000 } }
      : { result: { exists: true, reduction: 'spatial', n_cells: 1, n_points: 1, sampled: false,
        images: ['slice1'], settings: { image: 'slice1' }, trace_data: [{ name: 'Cluster 0', x: [8500], y: [7474] }] } }));
    render(<TissueMap {...props(callApi)} />);
    const toggle = await screen.findByRole('checkbox', { name: 'Show the tissue image' });
    expect(callApi.mock.calls.map(call => call[0])).toContain('/tissue-image?image=slice1');
    expect(plotRenderSpy.mock.calls.at(-1)[1].images[0]).toMatchObject({ source: 'data:image/png;base64,QUJD',
      layer: 'below', xref: 'x', yref: 'y', x: 0, y: 0, yanchor: 'top', sizex: 11628, sizey: 11000 });
    fireEvent.click(toggle);
    expect(plotRenderSpy.mock.calls.at(-1)[1].images).toEqual([]);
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
    await waitFor(() => expect(callApi.mock.calls.map(call => call[0])).toContain('/reduction-results?reduction=spatial&image=s2_Right'));
    expect(await screen.findByRole('combobox', { name: 'Section' })).toHaveValue('s2_Right');
  });

  it('shows a gene on the chosen section in place of the groups', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: ['Gene1', 'Gene2'] };
      if (url.startsWith('/feature-values')) return { gene: 'Gene2', expression: [0, 2.5], u1: [1, 2], u2: [3, 4], scale_max: 4, url };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 2, n_points: 2, sampled: false,
        images: ['s1_Left', 's2_Right'], settings: { image: 's1_Left' },
        trace_data: [{ name: 'Cluster 0', x: [1, 2], y: [3, 4] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    expect(await screen.findByText('Cluster 0')).toBeInTheDocument();
    await waitFor(() => expect(callApi).toHaveBeenCalledWith('/genes', {}, { useCache: false }));
    fireEvent.change(screen.getByLabelText('Show a gene'), { target: { value: 'gene2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByText(/Showing Gene2 expression, on one colour scale for all sections/)).toBeInTheDocument();
    expect(callApi.mock.calls.map(([url]) => url)).toContain('/feature-values?gene=Gene2&reduction=spatial&image=s1_Left');
    expect(screen.queryByText('Cluster 0')).not.toBeInTheDocument();
    const [traces] = plotRenderSpy.mock.calls.at(-1);
    expect(traces[0].marker.color).toEqual([0, 2.5]);
    expect(traces[0].marker).toMatchObject({ cmin: 0, cmax: 4 });
    fireEvent.change(screen.getByRole('combobox', { name: 'Section' }), { target: { value: 's2_Right' } });
    await waitFor(() => expect(callApi.mock.calls.some(call => call[0] === '/feature-values?gene=Gene2&reduction=spatial&image=s2_Right')).toBe(true));
    fireEvent.change(screen.getByLabelText('Show a gene'), { target: { value: 'Nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Gene "Nope" was not found.');
  });

  it('lists the genes with a spatial pattern and shows one on click', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      if (url.startsWith('/feature-values')) return { gene: 'GENE024', expression: [0, 1], u1: [1, 2], u2: [3, 4] };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 2, n_points: 2, sampled: false,
        spatial_genes: [{ gene: 'GENE024', morans_i: 0.96 }, { gene: 'GENE072', morans_i: 0.95 }],
        trace_data: [{ name: 'Cluster 0', x: [1, 2], y: [3, 4] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    expect(await screen.findByText('Genes with a spatial pattern')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'GENE024' }));
    expect(await screen.findByText(/Showing GENE024 expression/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'GENE024' })).toHaveAttribute('aria-pressed', 'true');
    // The tissue image may be requested after it, so look for the call, not the last one.
    expect(callApi.mock.calls.map(([url]) => url)).toContain('/feature-values?gene=GENE024&reduction=spatial');
  });

  it('draws which clusters neighbour each other on the tissue', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 2, n_points: 2, sampled: false,
        neighbourhood: { clusters: ['Cluster 0', 'Cluster 1'], z: [[20, -15], [-15, 18]], k: 6, permutations: 200 },
        trace_data: [{ name: 'Cluster 0', x: [1], y: [3] }, { name: 'Cluster 1', x: [2], y: [4] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    expect(await screen.findByText('Neighbouring clusters')).toBeInTheDocument();
    expect(screen.getByText(/200 random shuffles/)).toBeInTheDocument();
    const heatmap = plotRenderSpy.mock.calls.map(([traces]) => traces[0]).find(trace => trace?.type === 'heatmap');
    expect(heatmap.z).toEqual([[20, -15], [-15, 18]]);
    expect(heatmap.zmax).toBe(20);
  });

  it('switches the neighbourhood to the section on screen', async () => {
    plotRenderSpy.mockClear();
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 2, n_points: 2, sampled: false,
        settings: { image: 's1_sectionB' }, images: ['s1_sectionB', 's2_sectionA'],
        neighbourhood: {
          clusters: ['Cluster 0', 'Cluster 1', 'Cluster 2'], z: [[20, -15, 1], [-15, 18, 2], [1, 2, 3]], k: 6, permutations: 200,
          section: { image: 's1_sectionB', permutations: 100, z: [[9, -7, null], [-7, 5, null], [null, null, null]] },
        },
        trace_data: [{ name: 'Cluster 0', x: [1], y: [3] }, { name: 'Cluster 1', x: [2], y: [4] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    fireEvent.click(await screen.findByRole('button', { name: 'This section' }));
    expect(screen.getByText(/in s1_sectionB only/)).toBeInTheDocument();
    expect(screen.getByText(/100 random shuffles/)).toBeInTheDocument();
    const heatmaps = plotRenderSpy.mock.calls.map(([traces]) => traces[0]).filter(trace => trace?.type === 'heatmap');
    // Cluster 2 has no spots in this section, so it is left out.
    expect(heatmaps.at(-1).z).toEqual([[9, -7], [-7, 5]]);
    expect(heatmaps.at(-1).x).toEqual(['Cluster 0', 'Cluster 1']);
    fireEvent.click(screen.getByRole('button', { name: 'All sections' }));
    expect(screen.getByText(/200 random shuffles/)).toBeInTheDocument();
  });

  it('marks spatial genes with no pattern inside the section on screen', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 2, n_points: 2, sampled: false,
        settings: { image: 's2_sectionA' }, images: ['s1_sectionB', 's2_sectionA'], spatial_genes_section: 's2_sectionA',
        spatial_genes: [{ gene: 'GENE110', morans_i: 0.948, section_morans_i: -0.006 }, { gene: 'GENE068', morans_i: 0.933, section_morans_i: 0.96 }],
        trace_data: [{ name: 'Cluster 0', x: [1], y: [3] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    expect(await screen.findByText('Dashed: no pattern in this section.')).toHaveAttribute('title', expect.stringMatching(/within s2_sectionA/));
    expect(screen.getByRole('button', { name: 'GENE110' })).toHaveAttribute('title', "Moran's I 0.948 across sections, -0.006 in s2_sectionA");
    expect(screen.getByRole('button', { name: 'GENE110' }).className).toMatch(/border-dashed/);
    expect(screen.getByRole('button', { name: 'GENE068' }).className).not.toMatch(/border-dashed/);
  });

  it('lists clusters in number order in the neighbourhood heatmap', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 3, n_points: 3, sampled: false,
        neighbourhood: { clusters: ['Cluster 0', 'Cluster 10', 'Cluster 2'], z: [[1, 10, 2], [10, 100, 20], [2, 20, 4]], k: 6, permutations: 200 },
        trace_data: [{ name: 'Cluster 0', x: [1], y: [3] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    await waitFor(() => expect(plotRenderSpy.mock.calls.some(([traces]) => traces[0]?.type === 'heatmap')).toBe(true));
    const heatmap = plotRenderSpy.mock.calls.map(([traces]) => traces[0]).find(trace => trace?.type === 'heatmap');
    expect(heatmap.x).toEqual(['Cluster 0', 'Cluster 2', 'Cluster 10']);
    expect(heatmap.z).toEqual([[1, 2, 10], [2, 4, 20], [10, 20, 100]]);
  });

  it('names the grouping when the neighbourhood is computed for a metadata column', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 2, n_points: 2, sampled: false, group_by: 'cell_type',
        neighbourhood: { clusters: ['T cell', 'B cell'], z: [[4, -2], [-2, 5]], k: 6, permutations: 200, group_by: 'cell_type' },
        trace_data: [{ name: 'T cell', x: [1], y: [3] }, { name: 'B cell', x: [2], y: [4] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    expect(await screen.findByText('Neighbouring cell_type groups')).toBeInTheDocument();
    const heatmap = plotRenderSpy.mock.calls.map(([traces]) => traces[0]).find(trace => trace?.type === 'heatmap');
    expect(heatmap.x).toEqual(['T cell', 'B cell']);
  });

  it('labels the spots inside a drawn region and colours the map by that column', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      if (url === '/add-region') return { message: 'Labelled 2 spots as Edge in region.', column: 'region', region_spots: 2 };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 3, n_points: 3, sampled: false, settings: { image: 'slice1' },
        group_by_options: ['seurat_clusters'],
        trace_data: [{ name: 'Cluster 0', x: [1, 2], y: [3, 4] }, { name: 'Cluster 1', x: [9], y: [9] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Draw a region' }));
    expect(plotRenderSpy.mock.calls.at(-1)[1].dragmode).toBe('lasso');
    await React.act(async () => plotSelect.current({ lassoPoints: { x: [0, 5, 5, 0], y: [0, 0, 5, 5] } }));
    fireEvent.change(screen.getByLabelText('Region name'), { target: { value: 'Edge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save region' }));
    await waitFor(() => expect(callApi.mock.calls.at(-1)[0]).toBe('/reduction-results?reduction=spatial&group_by=region'));
    const saved = callApi.mock.calls.find(([url]) => url === '/add-region');
    expect(JSON.parse(saved[1].body)).toEqual({ column: 'region', label: 'Edge', x: [0, 5, 5, 0], y: [0, 0, 5, 5], image: 'slice1' });
    expect(await screen.findByText('Labelled 2 spots as Edge in region.')).toBeInTheDocument();
  });

  it('undoes the last saved region and drops a column it created', async () => {
    const callApi = vi.fn(async (url) => {
      if (url === '/genes') return { genes: [] };
      if (url === '/add-region') return { message: 'Labelled 2 spots as Edge in region.', column: 'region', region_spots: 2 };
      if (url === '/undo-region') return { message: 'Removed region Edge from region.', column: 'region', column_removed: true };
      return { result: {
        exists: true, reduction: 'spatial', n_cells: 3, n_points: 3, sampled: false, settings: { image: 'slice1' },
        group_by_options: ['seurat_clusters'],
        trace_data: [{ name: 'Cluster 0', x: [1, 2], y: [3, 4] }, { name: 'Cluster 1', x: [9], y: [9] }],
      } };
    });
    render(<TissueMap {...props(callApi)} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Draw a region' }));
    await React.act(async () => plotSelect.current({ lassoPoints: { x: [0, 5, 5, 0], y: [0, 0, 5, 5] } }));
    fireEvent.change(screen.getByLabelText('Region name'), { target: { value: 'Edge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save region' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Removed region Edge from region.')).toBeInTheDocument();
    expect(callApi).toHaveBeenCalledWith('/undo-region', expect.objectContaining({ method: 'POST', body: '{}' }), { useCache: false });
    await waitFor(() => expect(callApi.mock.calls.at(-1)[0]).toBe('/reduction-results?reduction=spatial'));
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('says the analysis is still opening instead of showing an empty page', () => {
    const view = { ...props(vi.fn()), sessionReady: false };
    render(<TissueMap {...view} />);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for the analysis to open');
    fireEvent.click(screen.getByRole('button', { name: 'Open Projects' }));
    expect(view.setActiveTab).toHaveBeenCalledWith('workspace');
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
