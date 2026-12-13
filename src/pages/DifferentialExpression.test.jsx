import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DifferentialExpression, { formatPValue } from './DifferentialExpression';

const currentWs = {
  id: 'ws-1',
  name: 'Personal Workspace',
  projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner' }],
  selectedProjectId: 'proj_1',
  objects: [{ id: 'ao_abc123', projectId: 'proj_1', displayName: 'PBMC 3k' }],
  selectedObjectIds: ['ao_abc123'],
};

function renderDeg(overrides = {}) {
  return render(
    <DifferentialExpression
      datasetInfo={{ id: 'ao_abc123', projectId: 'proj_1', name: 'PBMC 3k', liveState: 'attached' }}
      pipelineState={{ cluster: true }}
      currentWs={currentWs}
      userEmail="owner@example.com"
      objectId="ao_abc123"
      sessionReady
      {...overrides}
    />
  );
}

describe('DifferentialExpression durable worker UI', () => {
  beforeEach(() => {
    window.electronAPI = {
      createDegFindMarkersJob: vi.fn(async () => ({
        id: 'job_abc123',
        status: 'queued',
        jobType: 'deg.find_markers.v1',
        analysisObjectId: 'ao_abc123',
        parameters: {},
        logs: [],
      })),
      getProjectJob: vi.fn(async () => ({
        id: 'job_abc123',
        status: 'completed',
        jobType: 'deg.find_markers.v1',
        analysisObjectId: 'ao_abc123',
        parameters: { groupBy: 'seurat_clusters', assay: 'RNA', testUse: 'wilcox' },
        logs: [],
      })),
      getProjectJobLogs: vi.fn(async () => ({
        id: 'job_abc123',
        status: 'completed',
        logs: [
          {
            ts: '2026-07-01T00:00:00.000Z',
            level: 'info',
            message: 'Recorded summary; internal file vault/private/markers.csv storageUri storageKey state_key user-1:obj-ao_abc123',
          },
        ],
      })),
      listProjectJobArtifacts: vi.fn(async () => [
        {
          id: 'art_summary',
          artifactType: 'deg_summary',
          status: 'available',
          storageKind: 'metadata_only',
          metadata: {
            summary: {
              groupBy: 'seurat_clusters',
              assay: 'RNA',
              testUse: 'wilcox',
              nGroups: 2,
              groups: ['0', '1'],
              nMarkersTotal: 3,
              markersPerGroup: [{ group: '0', n: 2 }, { group: '1', n: 1 }],
              topMarkers: [
                { group: '0', gene: 'CD3D', avgLog2FC: 2.5, pct1: 0.9, pct2: 0.1, pValAdj: 1e-9, rank: 1 },
              ],
            },
            resolvedParams: {
              groupBy: 'seurat_clusters',
              assay: 'RNA',
              onlyPositive: true,
              minPct: 0.1,
              logfcThreshold: 0.25,
              testUse: 'wilcox',
              maxCellsPerIdent: null,
              randomSeed: null,
              topMarkersPerCluster: 10,
            },
            storage_uri: 'vault/private/summary.json',
            state_key: 'user-1:obj-ao_abc123',
          },
        },
        {
          id: 'art_markers',
          artifactType: 'deg_markers',
          status: 'available',
          storageKind: 'local_internal',
          storageUri: 'vault/private/markers.csv',
          metadata: { nRows: 3, storageKey: 'vault/private/markers.csv' },
        },
      ]),
      apiRequest: vi.fn(),
    };
  });

  afterEach(() => {
    delete window.electronAPI;
    vi.restoreAllMocks();
  });

  it('offers safe marker troubleshooting after a refused submission', async () => {
    window.electronAPI.createDegFindMarkersJob.mockRejectedValueOnce(new Error('vault/private/file'));
    renderDeg();
    fireEvent.click(screen.getByRole('button', { name: /Run marker analysis/i }));
    expect(await screen.findByText(/at least two groups and the selected assay/)).toBeVisible();
    expect(screen.queryByText(/vault/)).toBeNull();
  });

  it('launches a durable DEG job instead of the legacy live-R endpoint', async () => {
    renderDeg();

    fireEvent.click(screen.getByRole('button', { name: /Run marker analysis/i }));

    await waitFor(() => {
      expect(window.electronAPI.createDegFindMarkersJob).toHaveBeenCalledTimes(1);
    });

    expect(window.electronAPI.createDegFindMarkersJob).toHaveBeenCalledWith(
      'proj_1',
      'ao_abc123',
      expect.objectContaining({
        groupBy: 'seurat_clusters',
        assay: 'RNA',
        onlyPositive: true,
        minPct: 0.1,
        logfcThreshold: 0.25,
        testUse: 'wilcox',
        topMarkersPerCluster: 10,
      }),
      { executionTarget: 'local' }
    );
    expect(screen.queryByRole('combobox', { name: 'Run on' })).not.toBeInTheDocument();
    expect(window.electronAPI.apiRequest).not.toHaveBeenCalled();
    expect(window.electronAPI.getProjectJob).toHaveBeenCalledWith('proj_1', 'job_abc123');
    expect(window.electronAPI.getProjectJobLogs).toHaveBeenCalledWith('proj_1', 'job_abc123');
    expect(window.electronAPI.listProjectJobArtifacts).toHaveBeenCalledWith('proj_1', 'job_abc123');

    expect(await screen.findByText('CD3D')).toBeInTheDocument();
    expect(screen.getByText(/Top genes per group/i)).toBeInTheDocument();
    expect(screen.getByText(/The top genes for each group/i)).toBeInTheDocument();
    expect(screen.getByText(/full marker table can be downloaded/i)).toBeInTheDocument();
    expect(screen.queryByText(/art_summary|art_markers/i)).not.toBeInTheDocument();
  });

  it('offers categorical metadata columns such as a drawn region as groups', async () => {
    const callApi = vi.fn(async () => ({ meta_cols: [
      { name: 'region', type: 'character', n_unique: 2 },
      { name: 'nCount_RNA', type: 'numeric', n_unique: 900 },
      { name: 'barcode_like', type: 'character', n_unique: 500 },
    ] }));
    renderDeg({ callApi });
    const select = screen.getByRole('combobox', { name: 'Compare groups of' });
    expect(await screen.findByRole('option', { name: 'region' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'nCount_RNA' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'barcode_like' })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'region' } });
    fireEvent.click(screen.getByRole('button', { name: /Run marker analysis/i }));
    await waitFor(() => expect(window.electronAPI.createDegFindMarkersJob)
      .toHaveBeenCalledWith('proj_1', 'ao_abc123', expect.objectContaining({ groupBy: 'region' }), { executionTarget: 'local' }));
  });

  it('retries a busy object read and offers the spatial assay a Visium result has', async () => {
    let objectReads = 0;
    const callApi = vi.fn(async path => {
      if (path !== '/object-info') return {};
      objectReads += 1;
      return objectReads === 1
        ? { error: 'Analysis compute is busy. Wait a moment and try again.' }
        : { assays: ['Spatial'], active_assay: 'Spatial', meta_cols: [{ name: 'region', type: 'character', n_unique: 2 }] };
    });
    renderDeg({ callApi });
    const assay = screen.getByRole('combobox', { name: 'Expression values (assay)' });
    await waitFor(() => expect(assay).toHaveValue('Spatial'), { timeout: 3000 });
    expect(objectReads).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('option', { name: 'region' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'RNA' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Run marker analysis/i }));
    await waitFor(() => expect(window.electronAPI.createDegFindMarkersJob)
      .toHaveBeenCalledWith('proj_1', 'ao_abc123', expect.objectContaining({ assay: 'Spatial' }), { executionTarget: 'local' }));
  });

  it('offers the Slurm cluster when the project has one and sends the run there', async () => {
    window.electronAPI.listComputeTargets = vi.fn(async () => ({ targets: [
      { name: 'local', available: true }, { name: 'slurm', available: true, partition: 'normal' },
    ] }));
    renderDeg();
    const runOn = await screen.findByRole('combobox', { name: 'Run on' });
    fireEvent.change(runOn, { target: { value: 'slurm' } });
    fireEvent.click(screen.getByRole('button', { name: /Run marker analysis/i }));
    await waitFor(() => expect(window.electronAPI.createDegFindMarkersJob)
      .toHaveBeenCalledWith('proj_1', 'ao_abc123', expect.any(Object), { executionTarget: 'slurm' }));
  });

  it('allows a durable DEG job to queue while compute is temporarily unavailable', async () => {
    renderDeg({ computeStatus: { status: 'unavailable' } });

    const launch = screen.getByRole('button', { name: /Run marker analysis/i });
    expect(launch).toBeEnabled();
    expect(screen.getByText(/Analyses cannot run right now/)).toBeInTheDocument();
    fireEvent.click(launch);

    await waitFor(() => expect(window.electronAPI.createDegFindMarkersJob).toHaveBeenCalledTimes(1));
  });

  it('does not render internal storage, state, or raw marker fields from public metadata', async () => {
    const { container } = renderDeg();

    fireEvent.click(screen.getByRole('button', { name: /Run marker analysis/i }));
    await screen.findByText('CD3D');

    const text = container.textContent || '';
    expect(text).not.toMatch(/vault\/private/i);
    expect(text).not.toMatch(/storage_uri/i);
    expect(text).not.toMatch(/art_summary|art_markers|job_abc123/i);
    expect(text).not.toMatch(/storageKey/i);
    expect(text).not.toMatch(/state_key/i);
    expect(text).not.toMatch(/user-1:obj/i);
  });

  it('requires a selected DB-backed analysis object before launch', () => {
    renderDeg({
      datasetInfo: { id: 'legacy-object', projectId: 'proj_1', name: 'Legacy' },
      objectId: 'legacy-object',
    });

    expect(screen.getByRole('button', { name: /Run marker analysis/i })).toBeDisabled();
    expect(screen.getByText(/Select a dataset before running marker analysis/i)).toBeInTheDocument();
  });

  it('queues checkpoint-backed DEG when the interactive private R object is not attached', async () => {
    renderDeg({
      datasetInfo: { id: 'ao_abc123', projectId: 'proj_1', name: 'PBMC 3k', liveState: 'unknown' },
      sessionReady: false,
    });

    const launch = screen.getByRole('button', { name: /Run marker analysis/i });
    expect(launch).toBeEnabled();
    expect(screen.getByText(/can still run from the saved version/i)).toBeInTheDocument();
    expect(screen.queryByText('cluster groups required', { exact: true })).not.toBeInTheDocument();
    fireEvent.click(launch);
    await waitFor(() => expect(window.electronAPI.createDegFindMarkersJob).toHaveBeenCalledTimes(1));
  });

  it('does not queue checkpoint-backed DEG for another member\'s analysis object', () => {
    renderDeg({
      datasetInfo: {
        id: 'ao_abc123', projectId: 'proj_1', name: 'PBMC 3k', liveState: 'unknown', ownerUserId: 42,
      },
      userId: 7,
      sessionReady: false,
    });

    expect(screen.getByRole('button', { name: /Run marker analysis/i })).toBeDisabled();
    expect(screen.getByText(/belongs to another member/i)).toBeInTheDocument();
    expect(window.electronAPI.createDegFindMarkersJob).not.toHaveBeenCalled();
  });

  it('waits for live changes to save before launching', () => {
    renderDeg({ unsavedLiveChanges: true });

    expect(screen.getByText(/Saving your latest steps/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Run marker analysis/i })).toBeDisabled();
  });
});

it('prints a p-value too small to store as below the floor, not as zero', () => {
  expect(formatPValue(0)).toBe('< 1e-300');
  expect(formatPValue(6.29e-288)).toBe('6.29e-288');
  expect(formatPValue(null)).toBe('NA');
});
