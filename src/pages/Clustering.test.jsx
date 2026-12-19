import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('../components/Plot', () => ({ default: () => <div />, getPlotHoverStyle: theme => ({ theme }) }));
import Clustering from './Clustering';
beforeEach(() => localStorage.clear());
const props = { datasetInfo: { cells: 100 }, pipelineState: { pca: true }, userEmail: 'cluster@test.local', objectId: 'ao_cluster', sessionReady: false, openProvenance: vi.fn() };
it('keeps parameter editing manual and sends the selected values with provenance/cache context', async () => {
  const callApi = vi.fn(async () => ({ result: { n_clusters: 2, cluster_names: ['0', '1'], cluster_sizes: [60, 40] }, provenance: { id: 'cluster-result' } }));
  render(<Clustering {...props} pcaProvId="pca-source" callApi={callApi} />);
  fireEvent.change(screen.getByLabelText('Method'), { target: { value: '4' } });
  fireEvent.change(screen.getByLabelText('Resolution'), { target: { value: '0.75' } });
  fireEvent.change(screen.getByLabelText('Principal components used'), { target: { value: '12' } });
  expect(callApi).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Run clustering' }));
  await waitFor(() => expect(callApi).toHaveBeenCalledOnce());
  expect(callApi.mock.calls[0][0]).toContain('dims=12&resolution=0.75&algorithm=4');
  expect(callApi.mock.calls[0][2]).toEqual(expect.objectContaining({ parentIds: ['pca-source'], onlyIfCached: false, useCache: true, cacheParams: expect.objectContaining({ dims: 12, resolution: 0.75, algorithm: 4 }) }));
});
it('blocks incomplete or out-of-range numeric parameters instead of submitting NaN', () => {
  const callApi = vi.fn();
  render(<Clustering {...props} callApi={callApi} />);
  const dims = screen.getByLabelText('Principal components used');
  fireEvent.change(dims, { target: { value: '' } });
  expect(screen.getByRole('alert')).toHaveTextContent('Principal components used');
  expect(screen.getByRole('button', { name: 'Run clustering' })).toBeDisabled();
  fireEvent.change(dims, { target: { value: '12' } });
  fireEvent.change(screen.getByLabelText('Number of starts'), { target: { value: '0' } });
  expect(screen.getByRole('button', { name: 'Run clustering' })).toBeDisabled();
  expect(callApi).not.toHaveBeenCalled();
});
it('shows an existing clustering from the analysis without running it again', async () => {
  const callApi = vi.fn(async (endpoint) => endpoint.startsWith('/meta-values')
    ? { values: [{ value: '10', count: 5 }, { value: '1', count: 300 }, { value: '0', count: 400 }] }
    : {});
  render(<Clustering {...props} sessionReady pipelineState={{ pca: true, cluster: true }} callApi={callApi} />);
  const saved = await screen.findByRole('region', { name: 'Saved clustering' });
  await waitFor(() => expect(saved).toHaveTextContent('Saved clusters'));
  expect(saved).toHaveTextContent('Clusters3');
  expect(saved).toHaveTextContent('Cells705');
  // Only a cached lookup may touch /cluster; nothing is recomputed.
  expect(callApi.mock.calls.filter(([endpoint, , context]) => endpoint.startsWith('/cluster') && context?.onlyIfCached !== true)).toEqual([]);
});
it('clusters on the components chosen on the PCA page unless changed here', async () => {
  localStorage.setItem('cairn_params_pca_cluster_test_local_ao_cluster', JSON.stringify({ npcs: 50, dims: 11 }));
  const callApi = vi.fn(async () => ({ result: { n_clusters: 1, cluster_names: ['0'], cluster_sizes: [100] }, provenance: { id: 'c' } }));
  render(<Clustering {...props} callApi={callApi} />);
  expect(screen.getByLabelText('Principal components used')).toHaveValue(11);
  fireEvent.click(screen.getByRole('button', { name: 'Run clustering' }));
  await waitFor(() => expect(callApi).toHaveBeenCalledOnce());
  expect(callApi.mock.calls[0][0]).toContain('dims=11&');
});

it('offers a read-only comparison before the first clustering', async () => {
  const callApi = vi.fn(async () => ({ resolutions: [], cells: 100 }));
  render(<Clustering {...props} callApi={callApi} />);
  expect(screen.getByLabelText('Method')).toBeVisible();
  expect(screen.getByLabelText('Principal components used')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Compare resolutions' }));
  expect(callApi).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
  await waitFor(() => expect(callApi.mock.calls[0][0]).toMatch(/^\/cluster-sweep\?/));
  expect(callApi).toHaveBeenCalledTimes(1);
});
