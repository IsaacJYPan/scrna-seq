import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import IntegrationJobPanel, { integrationRunParams } from './IntegrationJobPanel';

const samples = [
  { datasetId: 'ds_1', sampleName: 'ctrl_1', conditionName: 'control' },
  { datasetId: 'ds_2', sampleName: 'stim_1', conditionName: 'stim' },
];
const origin = {
  id: 'job_origin', jobType: 'seurat.multisample.v1', status: 'completed', executionTarget: 'local', analysisObjectId: 'ao_input',
  parameters: { samples, normalizationMethod: 'SCTransform', clusterResolution: 0.5 },
};

function mockApi(overrides = {}) {
  const api = {
    listProjectJobs: vi.fn(async (_projectId, filters) => (filters.resultAnalysisObjectId ? [origin] : [])),
    createMultiSampleSeuratPipelineJob: vi.fn(async () => ({ id: 'job_rpca', status: 'queued', parameters: { integrationMethod: 'rpca' } })),
    getProjectJob: vi.fn(async () => ({ id: 'job_rpca', status: 'running' })),
    cancelProjectJob: vi.fn(async () => ({})),
    ...overrides,
  };
  window.electronAPI = api;
  return api;
}

afterEach(() => { delete window.electronAPI; });

describe('IntegrationJobPanel', () => {
  it('re-runs the pipeline behind the object with RPCA on LogNormalize, and can stop it', async () => {
    const api = mockApi();
    render(<IntegrationJobPanel activeProjectId="p1" objectId="ao_1" datasetInfo={{ id: 'ao_1' }} />);
    expect(await screen.findByText('ctrl_1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Run integration/ }));
    await waitFor(() => expect(api.createMultiSampleSeuratPipelineJob).toHaveBeenCalled());
    const [projectId, request] = api.createMultiSampleSeuratPipelineJob.mock.calls[0];
    expect(projectId).toBe('p1');
    expect(request).toEqual({
      samples,
      analysisObjectId: 'ao_input',
      params: { normalizationMethod: 'LogNormalize', clusterResolution: 0.5, integrationMethod: 'rpca' },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Stop integration/ }));
    await waitFor(() => expect(api.cancelProjectJob).toHaveBeenCalledWith('p1', 'job_rpca'));
  });

  it('says when the version is already integrated', async () => {
    const harmonyOrigin = { ...origin, parameters: { ...origin.parameters, normalizationMethod: 'LogNormalize', integrationMethod: 'harmony' } };
    mockApi({ listProjectJobs: vi.fn(async (_projectId, filters) => (filters.resultAnalysisObjectId ? [harmonyOrigin] : [])) });
    render(<IntegrationJobPanel activeProjectId="p1" objectId="ao_1" datasetInfo={{ id: 'ao_1' }} />);
    expect(await screen.findByText(/already integrated with Harmony/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Run with Seurat RPCA/ })).toBeInTheDocument();
  });

  it('explains when the object was not made by the multi-sample pipeline', async () => {
    mockApi({ listProjectJobs: vi.fn(async () => []) });
    render(<IntegrationJobPanel activeProjectId="p1" objectId="ao_1" datasetInfo={{ id: 'ao_1' }} />);
    expect(await screen.findByText('Not needed for this dataset')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Run integration/ })).not.toBeInTheDocument();
  });

  it('follows an integration run already started from the same input', async () => {
    const api = mockApi({
      listProjectJobs: vi.fn(async (_projectId, filters) => (filters.resultAnalysisObjectId
        ? [origin]
        : [{ id: 'job_rpca', status: 'running', parameters: { integrationMethod: 'rpca' } }, origin])),
    });
    render(<IntegrationJobPanel activeProjectId="p1" objectId="ao_1" datasetInfo={{ id: 'ao_1' }} />);
    expect(await screen.findByRole('button', { name: /Stop integration/ })).toBeInTheDocument();
    expect(api.listProjectJobs).toHaveBeenCalledWith('p1', { jobType: 'seurat.multisample.v1', analysisObjectId: 'ao_input' });
  });

  it('follows a saved version back to the pipeline run that made it', async () => {
    const api = mockApi({
      listProjectJobs: vi.fn(async (_projectId, filters) => {
        if (filters.resultAnalysisObjectId === 'ao_saved') return [{ id: 'job_save', jobType: 'checkpoint.save.v1', analysisObjectId: 'ao_1' }];
        if (filters.resultAnalysisObjectId === 'ao_1') return [origin];
        return [];
      }),
    });
    render(<IntegrationJobPanel activeProjectId="p1" objectId="ao_saved" datasetInfo={{ id: 'ao_saved' }} />);
    expect(await screen.findByText('ctrl_1')).toBeInTheDocument();
    expect(api.listProjectJobs).toHaveBeenCalledWith('p1', { resultAnalysisObjectId: 'ao_1', status: 'completed' });
  });

  it('drops the sample list from the reused parameters', () => {
    expect(integrationRunParams({ samples, minFeatures: 200 })).toEqual({ minFeatures: 200, normalizationMethod: 'LogNormalize', integrationMethod: 'rpca' });
  });
});
