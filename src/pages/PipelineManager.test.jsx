import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PipelineManager from './PipelineManager';
import { runParams, summaryDisplayEntries } from '../components/SeuratPipelinePanel';
import { DEFAULT_PIPELINE_ID, getDefaultPipelineManifest } from '../pipelines/pipelineRegistry';

const currentWs = {
  id: 'ws-1',
  name: 'Personal Workspace',
  type: 'personal',
  projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner' }],
  selectedProjectId: 'proj_1',
  objects: [{ id: 'ao_abc123', projectId: 'proj_1', name: 'PBMC 3k' }],
  selectedObjectIds: ['ao_abc123'],
};

function trustedManifest(id = 'trusted-inspection-view', name = 'Trusted Inspection View') {
  return {
    schemaVersion: 1,
    id,
    name,
    tabs: [{ id: 'inspect', label: 'Inspect', moduleKey: 'inspectObject' }],
  };
}

function trustedDefinition(manifest, id = `pipe_${manifest.id}`) {
  return {
    id,
    manifestId: manifest.id,
    projectId: null,
    visibility: 'platform',
    builtin: false,
    name: manifest.name,
    manifest,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function renderPipelineManager(overrides = {}) {
  const props = {
    currentWs,
    datasetInfo: { id: 'ao_abc123', projectId: 'proj_1' },
    activePipeline: getDefaultPipelineManifest(),
    onPipelineSelectionChanged: vi.fn(),
    updateActiveWorkspace: vi.fn(),
    onSelectAnalysisObject: vi.fn(),
    setActiveTab: vi.fn(),
    ...overrides,
  };
  const view = render(<PipelineManager {...props} />);
  return { ...view, props };
}

describe('PipelineManager', () => {
  beforeEach(() => {
    const manifest = getDefaultPipelineManifest();
    window.electronAPI = {
      listProjectPipelineDefinitions: vi.fn(async () => [{
        id: manifest.id,
        name: manifest.name,
        visibility: 'builtin',
        manifest,
      }]),
      getProjectPipelineSelection: vi.fn(async () => ({
        projectId: 'proj_1',
        pipelineId: manifest.id,
        definition: { id: manifest.id, name: manifest.name, manifest },
      })),
      setProjectPipelineSelection: vi.fn(async (_projectId, pipelineId) => ({
        projectId: 'proj_1',
        pipelineId,
        definition: { id: manifest.id, name: manifest.name, manifest },
      })),
      getPipelineRegistryCapabilities: vi.fn(async () => ({ canPublishPipelineManifests: false })),
      publishPipelineRegistryDefinition: vi.fn(),
      listDatasets: vi.fn(async () => []),
      uploadDataset: vi.fn(),
      createProjectAnalysisObject: vi.fn(),
      createSeuratPipelineJob: vi.fn(),
      createMultiSampleSeuratPipelineJob: vi.fn(),
      createSpatialSeuratPipelineJob: vi.fn(),
      createProjectJob: vi.fn(),
      getProjectJob: vi.fn(),
      getProjectAnalysisObject: vi.fn(),
      getProjectJobLogs: vi.fn(),
      listProjectJobArtifacts: vi.fn(),
    };
  });

  afterEach(() => {
    // The Seurat panel remembers its sample sheet per project between visits.
    window.localStorage.clear();
    delete window.electronAPI;
    vi.restoreAllMocks();
  });

  it('loads the per-project trusted pipeline selection and renders default modules', async () => {
    renderPipelineManager();

    expect(await screen.findByText('Pipelines')).toBeInTheDocument();
    expect(screen.getAllByText('Standard scRNA-seq workflow').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Quality control').length).toBeGreaterThan(0);
    expect(window.electronAPI.getProjectPipelineSelection).toHaveBeenCalledWith('proj_1');
  });

  it('keeps data upload and workflow launch read-only for project viewers', async () => {
    renderPipelineManager({
      currentWs: {
        ...currentWs,
        projects: [{ ...currentWs.projects[0], role: 'viewer' }],
      },
    });

    expect(await screen.findByText(/project is read-only for your role/i)).toBeInTheDocument();
    expect(screen.getByText(/uploads are disabled for your role/i)).toBeInTheDocument();
    expect(screen.queryByTestId('seurat-pipeline-upload')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    expect(screen.getByRole('button', { name: 'Run pipeline' })).toBeDisabled();
    expect(window.electronAPI.uploadDataset).not.toHaveBeenCalled();
    expect(window.electronAPI.createSeuratPipelineJob).not.toHaveBeenCalled();
  });

  it('keeps edited settings when switching approaches and revealing conditional parameters', async () => {
    renderPipelineManager();
    const panel = await screen.findByTestId('seurat-pipeline-panel');
    const ui = within(panel);
    expect(ui.queryByRole('heading', { name: 'Run status' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    expect(ui.getByText(/Defaults: keep cells with 200–6,000 genes/)).toBeInTheDocument();
    expect(ui.queryByLabelText('Resolution')).not.toBeInTheDocument();
    fireEvent.click(ui.getByRole('button', { name: 'Change settings' }));
    expect(ui.getAllByRole('group').map(group => group.getAttribute('aria-labelledby')).filter(Boolean)).toHaveLength(6);
    expect(within(ui.getByRole('group', { name: 'Quality control' })).getByLabelText('Max mitochondrial RNA (%)')).toBeInTheDocument();
    expect(within(ui.getByRole('group', { name: 'PCA' })).getByLabelText('Principal components (PCs)')).toBeInTheDocument();
    fireEvent.change(ui.getByLabelText('Resolution'), { target: { value: '0.65' } });
    fireEvent.change(ui.getByLabelText('Max mitochondrial RNA (%)'), { target: { value: '7.5' } });
    fireEvent.click(ui.getByLabelText('Apply QC filter'));
    expect(ui.queryByLabelText('Max mitochondrial RNA (%)')).not.toBeInTheDocument();
    fireEvent.click(ui.getByLabelText('Apply QC filter'));
    expect(ui.getByLabelText('Max mitochondrial RNA (%)')).toHaveValue('7.5');
    fireEvent.change(ui.getByLabelText('Scale factor'), { target: { value: '12000' } });
    fireEvent.change(ui.getByRole('combobox', { name: 'Normalization', exact: true }), { target: { value: 'SCTransform' } });
    expect(ui.queryByLabelText('Scale factor')).not.toBeInTheDocument();
    fireEvent.change(ui.getByRole('combobox', { name: 'Normalization', exact: true }), { target: { value: 'LogNormalize' } });
    expect(ui.getByLabelText('Scale factor')).toHaveValue(12000);
    fireEvent.click(ui.getByRole('tab', { name: 'Step-by-step analysis' }));
    expect(ui.getByRole('tabpanel', { name: 'Step-by-step analysis' })).toBeVisible();
    expect(ui.queryByRole('button', { name: 'Run pipeline' })).not.toBeInTheDocument();
    fireEvent.click(ui.getByRole('tab', { name: 'Run whole pipeline' }));
    expect(ui.getByLabelText('Resolution')).toHaveValue('0.65');
    expect(window.electronAPI.createSeuratPipelineJob).not.toHaveBeenCalled();
  });

  it('supports keyboard approach selection and requires an opened analysis for inspection', async () => {
    const { props } = renderPipelineManager();
    const ui = within(await screen.findByTestId('seurat-pipeline-panel'));
    const importTab = ui.getByRole('tab', { name: 'Import data' });
    const guided = ui.getByRole('tab', { name: 'Step-by-step analysis' });
    importTab.focus();
    fireEvent.keyDown(importTab, { key: 'ArrowRight' });
    expect(guided).toHaveAttribute('aria-selected', 'true');
    expect(guided).toHaveFocus();
    expect(ui.queryByRole('button', { name: 'Open Quality control' })).toBeNull();
    fireEvent.click(ui.getByRole('button', { name: 'Choose a dataset' }));
    expect(props.setActiveTab).toHaveBeenCalledWith('workspace');
    fireEvent.keyDown(guided, { key: 'Home' });
    expect(importTab).toHaveFocus();
    expect(importTab).toHaveAttribute('aria-selected', 'true');
    expect(window.electronAPI.createProjectJob).not.toHaveBeenCalled();
  });

  it('offers Add dataset on the step-by-step path when the project has no datasets', async () => {
    const onAddDataset = vi.fn();
    renderPipelineManager({ currentWs: { ...currentWs, objects: [] }, datasetInfo: null, onAddDataset });
    const ui = within(await screen.findByTestId('seurat-pipeline-panel'));
    fireEvent.click(ui.getByRole('tab', { name: 'Step-by-step analysis' }));
    expect(ui.getByText(/This project has no datasets yet/)).toBeInTheDocument();
    fireEvent.click(ui.getByRole('button', { name: 'Add dataset' }));
    expect(onAddDataset).toHaveBeenCalled();
  });

  it('opens individual inspection pages on the selected live analysis without submitting a whole job', async () => {
    const { props } = renderPipelineManager({ currentWs: {
      ...currentWs, objects: [{ ...currentWs.objects[0], liveState: 'attached' }],
    } });
    const ui = within(await screen.findByTestId('seurat-pipeline-panel'));
    fireEvent.click(ui.getByRole('tab', { name: 'Step-by-step analysis' }));
    for (const [name, route] of [['Inspect', 'inspect'], ['Quality control', 'qc'], ['Normalize', 'normalize'], ['PCA', 'pca'], ['Cluster', 'cluster'], ['UMAP', 'umap'], ['Integration (if needed)', 'integrate']]) {
      fireEvent.click(ui.getByRole('button', { name: `Open ${name}`, exact: true }));
      expect(props.onSelectAnalysisObject).toHaveBeenLastCalledWith('proj_1', 'ao_abc123');
      expect(props.setActiveTab).toHaveBeenLastCalledWith(route);
    }
    expect(window.electronAPI.createSeuratPipelineJob).not.toHaveBeenCalled();
    expect(window.electronAPI.createProjectJob).not.toHaveBeenCalled();
  });

  it('blocks the run and says why while a setting is out of range', async () => {
    window.electronAPI.listDatasets.mockResolvedValue([{ id: 'ds_numeric', fileType: 'tenx_h5', originalFilename: 'PBMC.h5', uploadStatus: 'uploaded', validationStatus: 'valid' }]);
    const object = { ...currentWs.objects[0], datasetId: 'ds_numeric' };
    renderPipelineManager({ currentWs: { ...currentWs, objects: [object] } });
    const ui = within(await screen.findByTestId('seurat-pipeline-panel'));
    await ui.findByText('PBMC.h5');
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    fireEvent.click(ui.getByRole('button', { name: 'Change settings' }));
    fireEvent.change(ui.getByLabelText('Principal components (PCs)'), { target: { value: '0' } });
    expect(ui.getByText('Use a number from 2 to 100.')).toBeInTheDocument();
    expect(ui.getByText(/One setting needs fixing before this can run/)).toBeInTheDocument();
    expect(ui.getByRole('button', { name: 'Run pipeline' })).toBeDisabled();
    fireEvent.change(ui.getByLabelText('Principal components (PCs)'), { target: { value: '30' } });
    expect(ui.getByRole('button', { name: 'Run pipeline' })).toBeEnabled();
  });

  it('submits edited numeric parameters as numbers in one complete pipeline job', async () => {
    window.electronAPI.listDatasets.mockResolvedValue([{ id: 'ds_numeric', fileType: 'tenx_h5', originalFilename: 'PBMC.h5', uploadStatus: 'uploaded', validationStatus: 'valid' }]);
    window.electronAPI.createSeuratPipelineJob.mockResolvedValue({ id: 'job_numeric', status: 'queued' });
    window.electronAPI.getProjectJob.mockResolvedValue({ id: 'job_numeric', status: 'queued' });
    const object = { ...currentWs.objects[0], datasetId: 'ds_numeric' };
    renderPipelineManager({ currentWs: { ...currentWs, objects: [object] } });
    const ui = within(await screen.findByTestId('seurat-pipeline-panel'));
    await ui.findByText('PBMC.h5');
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    fireEvent.click(ui.getByRole('button', { name: 'Change settings' }));
    fireEvent.change(ui.getByLabelText('Resolution'), { target: { value: '0.65' } });
    fireEvent.change(ui.getByLabelText('Principal components (PCs)'), { target: { value: '35' } });
    expect(ui.getByRole('button', { name: 'Reset 2 changes' })).toBeEnabled();
    fireEvent.change(ui.getByLabelText('Minimum distance'), { target: { value: '0.25' } });
    fireEvent.click(ui.getByLabelText('Apply QC filter'));
    fireEvent.click(ui.getByText('Reproducibility'));
    fireEvent.change(ui.getByLabelText('Seed (default 42)'), { target: { value: '42' } });
    fireEvent.click(ui.getByRole('button', { name: 'Run pipeline' }));
    await waitFor(() => expect(window.electronAPI.createSeuratPipelineJob).toHaveBeenCalledTimes(1));
    expect(window.electronAPI.createSeuratPipelineJob).toHaveBeenCalledWith('proj_1', expect.objectContaining({
      analysisObjectId: 'ao_abc123', datasetId: 'ds_numeric',
      params: expect.objectContaining({ clusterResolution: 0.65, pcaDims: 35, umapMinDist: 0.25, applyQcFilter: false, seed: 42 }),
    }));
    expect(window.electronAPI.createProjectAnalysisObject).not.toHaveBeenCalled();
  });

  it('previews QC by stopping after quality control without filtering', async () => {
    window.electronAPI.listDatasets.mockResolvedValue([{ id: 'ds_numeric', fileType: 'tenx_h5', originalFilename: 'PBMC.h5', uploadStatus: 'uploaded', validationStatus: 'valid' }]);
    window.electronAPI.createSeuratPipelineJob.mockResolvedValue({ id: 'job_qc', status: 'queued' });
    window.electronAPI.getProjectJob.mockResolvedValue({ id: 'job_qc', status: 'queued' });
    const object = { ...currentWs.objects[0], datasetId: 'ds_numeric' };
    renderPipelineManager({ currentWs: { ...currentWs, objects: [object] } });
    const ui = within(await screen.findByTestId('seurat-pipeline-panel'));
    await ui.findByText('PBMC.h5');
    expect(ui.getByRole('tab', { name: 'Import data' })).toHaveAttribute('aria-selected', 'true');
    expect(ui.queryByRole('heading', { name: /Pipeline settings/ })).toBeNull();
    fireEvent.click(ui.getByRole('button', { name: 'Continue step by step' }));
    expect(window.electronAPI.createSeuratPipelineJob).not.toHaveBeenCalled();
    fireEvent.click(ui.getByRole('button', { name: 'Preview QC first' }));
    await waitFor(() => expect(window.electronAPI.createSeuratPipelineJob).toHaveBeenCalledTimes(1));
    expect(window.electronAPI.createSeuratPipelineJob.mock.calls[0][1].params)
      .toEqual(expect.objectContaining({ stopAfter: 'qc', applyQcFilter: false, minCells: 0, minFeatures: 0 }));
  });

  it('uses the workspace-selected project for user-project pipeline selection', async () => {
    renderPipelineManager({
      currentWs: {
        ...currentWs,
        projects: [
          { id: 'proj_1', name: 'PBMC Project', role: 'owner' },
          { id: 'proj_2', name: 'Spatial Project', role: 'owner' },
        ],
        selectedProjectId: 'proj_2',
      },
      datasetInfo: { id: 'ao_abc123', projectId: 'proj_1' },
    });

    await screen.findByText('Pipelines');
    expect(window.electronAPI.getProjectPipelineSelection).toHaveBeenCalledWith('proj_2');
  });

  it('keeps manifest publication and platform capability administration out of the researcher interface', async () => {
    window.electronAPI.getPipelineRegistryCapabilities = vi.fn(async () => ({ canPublishPipelineManifests: true }));

    renderPipelineManager();

    await screen.findByText('Pipelines');
    expect(screen.queryByRole('heading', { name: /Publish Trusted Pipeline Manifest/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Manifest JSON')).not.toBeInTheDocument();
    expect(window.electronAPI.getPipelineRegistryCapabilities).not.toHaveBeenCalled();
    expect(window.electronAPI.publishPipelineRegistryDefinition).not.toHaveBeenCalled();
  });

  it('falls back visibly when a previously selected registry definition is unavailable', async () => {
    window.electronAPI.getProjectPipelineSelection = vi.fn(async () => ({
      projectId: 'proj_1',
      pipelineId: 'pipe_removed',
      selectionUnavailable: true,
    }));
    const onPipelineSelectionChanged = vi.fn();

    renderPipelineManager({ onPipelineSelectionChanged });

    expect(await screen.findByText(/previous workflow is no longer available/i)).toBeInTheDocument();
    expect(onPipelineSelectionChanged).toHaveBeenLastCalledWith(expect.objectContaining({
      id: DEFAULT_PIPELINE_ID,
    }));
    expect(screen.getAllByText('Standard scRNA-seq workflow').length).toBeGreaterThan(0);
  });

  it('ignores invalid global registry entries returned by a compromised or stale server', async () => {
    const invalidManifest = {
      ...trustedManifest('tampered-pipeline', 'Tampered Pipeline'),
      tabs: [{
        id: 'inspect',
        label: 'Inspect',
        moduleKey: 'inspectObject',
        endpoint: '/api/arbitrary-r',
      }],
    };
    window.electronAPI.listProjectPipelineDefinitions = vi.fn(async () => [
      trustedDefinition(invalidManifest, 'pipe_tampered'),
    ]);
    window.electronAPI.getProjectPipelineSelection = vi.fn(async () => ({
      projectId: 'proj_1',
      pipelineId: 'pipe_tampered',
    }));
    const onPipelineSelectionChanged = vi.fn();

    renderPipelineManager({ onPipelineSelectionChanged });

    expect(await screen.findByText(/invalid registry entries were ignored by the browser/i)).toBeInTheDocument();
    expect(screen.queryByText('Tampered Pipeline')).not.toBeInTheDocument();
    expect(onPipelineSelectionChanged).toHaveBeenLastCalledWith(expect.objectContaining({
      id: DEFAULT_PIPELINE_ID,
    }));
  });

  it('returns to the first tab when another project is opened', async () => {
    const initial = renderPipelineManager();
    fireEvent.click(await screen.findByRole('tab', { name: 'Imported pipelines' }));
    expect(screen.getByRole('tab', { name: 'Imported pipelines' })).toHaveAttribute('aria-selected', 'true');

    initial.rerender(<PipelineManager
      {...initial.props}
      currentWs={{
        ...currentWs,
        projects: [
          { id: 'proj_1', name: 'PBMC Project', role: 'owner' },
          { id: 'proj_2', name: 'Spatial Project', role: 'owner' },
        ],
        selectedProjectId: 'proj_2',
      }}
    />);

    await waitFor(() => expect(screen.getByRole('tab', { name: 'Data & analysis' })).toHaveAttribute('aria-selected', 'true'));
  });

  it('does not let a late response from the previous project replace the current project registry', async () => {
    const projectOneList = deferred();
    const projectOneSelection = deferred();
    const projectOneManifest = trustedManifest('project-one-view', 'Project One Pipeline');
    const projectTwoManifest = trustedManifest('project-two-view', 'Project Two Pipeline');
    const projectOneDefinition = trustedDefinition(projectOneManifest, 'pipe_project_one');
    const projectTwoDefinition = trustedDefinition(projectTwoManifest, 'pipe_project_two');
    window.electronAPI.listProjectPipelineDefinitions = vi.fn(projectId => (
      projectId === 'proj_1' ? projectOneList.promise : Promise.resolve([projectTwoDefinition])
    ));
    window.electronAPI.getProjectPipelineSelection = vi.fn(projectId => (
      projectId === 'proj_1'
        ? projectOneSelection.promise
        : Promise.resolve({ projectId: 'proj_2', pipelineId: projectTwoDefinition.id })
    ));
    const onPipelineSelectionChanged = vi.fn();
    const initial = renderPipelineManager({ onPipelineSelectionChanged });
    const projectTwoWorkspace = {
      ...currentWs,
      projects: [
        { id: 'proj_1', name: 'PBMC Project', role: 'owner' },
        { id: 'proj_2', name: 'Spatial Project', role: 'owner' },
      ],
      selectedProjectId: 'proj_2',
    };

    initial.rerender(<PipelineManager
      {...initial.props}
      currentWs={projectTwoWorkspace}
      onPipelineSelectionChanged={onPipelineSelectionChanged}
    />);

    expect(await screen.findAllByText('Project Two Pipeline')).not.toHaveLength(0);
    await act(async () => {
      projectOneList.resolve([projectOneDefinition]);
      projectOneSelection.resolve({ projectId: 'proj_1', pipelineId: projectOneDefinition.id });
      await projectOneList.promise;
      await projectOneSelection.promise;
    });

    expect(screen.queryByText('Project One Pipeline')).not.toBeInTheDocument();
    expect(onPipelineSelectionChanged).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'project-two-view',
    }));
  });

  it('serializes refresh and selection so a refresh cannot capture and restore an older selection', async () => {
    const pipelineA = trustedDefinition(trustedManifest('pipeline-a', 'Pipeline A'), 'pipe_pipeline_a');
    const pipelineB = trustedDefinition(trustedManifest('pipeline-b', 'Pipeline B'), 'pipe_pipeline_b');
    window.electronAPI.listProjectPipelineDefinitions = vi.fn(async () => [pipelineA, pipelineB]);
    window.electronAPI.getProjectPipelineSelection = vi.fn(async () => ({
      projectId: 'proj_1',
      pipelineId: pipelineA.id,
    }));

    renderPipelineManager();

    const pipelineBButton = await screen.findByRole('button', { name: /Pipeline B/i });
    await waitFor(() => expect(pipelineBButton).toBeEnabled());
    const refreshList = deferred();
    const refreshSelection = deferred();
    window.electronAPI.listProjectPipelineDefinitions.mockImplementationOnce(() => refreshList.promise);
    window.electronAPI.getProjectPipelineSelection.mockImplementationOnce(() => refreshSelection.promise);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
    expect(pipelineBButton).toBeDisabled();
    fireEvent.click(pipelineBButton);
    expect(window.electronAPI.setProjectPipelineSelection).not.toHaveBeenCalled();

    await act(async () => {
      refreshList.resolve([pipelineA, pipelineB]);
      refreshSelection.resolve({ projectId: 'proj_1', pipelineId: pipelineA.id });
      await Promise.all([refreshList.promise, refreshSelection.promise]);
    });

    await waitFor(() => expect(pipelineBButton).toBeEnabled());
  });

  it('clears an obsolete selection operation when the active project changes', async () => {
    const projectOneA = trustedDefinition(trustedManifest('project-one-a', 'Project One A'), 'pipe_project_one_a');
    const projectOneB = trustedDefinition(trustedManifest('project-one-b', 'Project One B'), 'pipe_project_one_b');
    const projectTwoA = trustedDefinition(trustedManifest('project-two-a', 'Project Two A'), 'pipe_project_two_a');
    const projectTwoB = trustedDefinition(trustedManifest('project-two-b', 'Project Two B'), 'pipe_project_two_b');
    const pendingSelection = deferred();
    window.electronAPI.listProjectPipelineDefinitions = vi.fn(async projectId => (
      projectId === 'proj_1' ? [projectOneA, projectOneB] : [projectTwoA, projectTwoB]
    ));
    window.electronAPI.getProjectPipelineSelection = vi.fn(async projectId => ({
      projectId,
      pipelineId: projectId === 'proj_1' ? projectOneA.id : projectTwoA.id,
    }));
    window.electronAPI.setProjectPipelineSelection = vi.fn(() => pendingSelection.promise);
    const onPipelineSelectionChanged = vi.fn();
    const initial = renderPipelineManager({ onPipelineSelectionChanged });

    fireEvent.click(await screen.findByRole('button', { name: /Project One B/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Use pipeline' }));
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();

    initial.rerender(<PipelineManager
      {...initial.props}
      currentWs={{
        ...currentWs,
        projects: [
          { id: 'proj_1', name: 'PBMC Project', role: 'owner' },
          { id: 'proj_2', name: 'Spatial Project', role: 'owner' },
        ],
        selectedProjectId: 'proj_2',
      }}
      onPipelineSelectionChanged={onPipelineSelectionChanged}
    />);

    const projectTwoBButton = await screen.findByRole('button', { name: /Project Two B/i });
    await waitFor(() => expect(projectTwoBButton).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();

    await act(async () => {
      pendingSelection.resolve({
        projectId: 'proj_1',
        pipelineId: projectOneB.id,
        definition: projectOneB,
      });
      await pendingSelection.promise;
    });

    expect(screen.queryByText('Project One B')).not.toBeInTheDocument();
    expect(onPipelineSelectionChanged).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'project-two-a',
    }));
  });

  it('labels the supported Seurat pipeline format and rejects unsupported uploads before API contact', async () => {
    renderPipelineManager();

    expect(await screen.findByTestId('seurat-pipeline-panel')).toHaveTextContent(/10x Genomics filtered feature-barcode matrix HDF5/i);
    expect(screen.getByTestId('seurat-pipeline-panel')).toHaveTextContent(/filtered_feature_bc_matrix\.h5/i);

    const input = screen.getByTestId('seurat-pipeline-upload');
    const file = new File(['not-h5'], 'counts.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText(/Unsupported for this pipeline/i)).toBeInTheDocument();
    expect(window.electronAPI.uploadDataset).not.toHaveBeenCalled();
  });

  it('previews Visium sections without downstream settings and opens filters from the result', async () => {
    expect(runParams({ binSizeUm: 8, clusterResolution: '' }, { preview: true, spatial: true })).toEqual({
      stopAfter: 'qc', applyQcFilter: false, minCells: 0, minFeatures: 0, binSizeUm: 8,
    });
    window.electronAPI.listDatasets.mockResolvedValue([{
      id: 'ds_a', fileType: 'visium_zip', originalFilename: 'tissue.zip',
      uploadStatus: 'uploaded', validationStatus: 'valid',
    }]);
    const input = { id: 'ao_input', projectId: 'proj_1', datasetId: 'ds_a', objectType: 'matrix' };
    window.electronAPI.createProjectAnalysisObject.mockResolvedValue(input);
    const job = { id: 'job_preview', status: 'completed', jobType: 'spatial.seurat.v1',
      datasetId: 'ds_a', analysisObjectId: input.id, resultAnalysisObjectId: 'ao_qc' };
    window.electronAPI.createSpatialSeuratPipelineJob.mockResolvedValue(job);
    window.electronAPI.getProjectJob.mockResolvedValue(job);
    window.electronAPI.listProjectJobArtifacts.mockResolvedValue([{
      artifactType: 'pipeline_summary', metadata: { summary: { completedStage: 'qc', percentMtAvailable: false,
        diagnostics: { sampleQc: [{ sample: 'Slice A', cells: 320, genes: { median: 987 } }] } } },
    }]);
    renderPipelineManager({ currentWs: { ...currentWs, objects: [], selectedObjectIds: [] }, datasetInfo: null });
    fireEvent.click(await screen.findByRole('button', { name: /Spatial transcriptomics/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue step by step' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview spatial QC' }));
    expect(await screen.findByRole('table', { name: 'Slice A · 320 spots' })).toHaveTextContent('987');
    expect(screen.getByText(/Mitochondrial RNA is unavailable/)).toBeVisible();
    expect(window.electronAPI.createSpatialSeuratPipelineJob.mock.calls[0][1].params)
      .toEqual({ stopAfter: 'qc', applyQcFilter: false, minCells: 0, minFeatures: 0 });
    expect(screen.queryByRole('button', { name: 'Continue to marker analysis' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review spatial filters' }));
    expect(screen.getByRole('group', { name: 'Quality control' })).toBeVisible();
    expect(window.electronAPI.createSpatialSeuratPipelineJob).toHaveBeenCalledTimes(1);
  });

  it('uploads a classic Visium bundle and launches the spatial Seurat workflow', async () => {
    window.electronAPI.uploadDataset = vi.fn(async () => ({
      id: 'ds_spatial123',
      fileType: 'visium_zip',
      originalFilename: 'sample_outs.zip',
      uploadStatus: 'uploaded',
      validationStatus: 'valid',
    }));
    window.electronAPI.createProjectAnalysisObject = vi.fn(async () => ({
      id: 'ao_spatial_input',
      projectId: 'proj_1',
      datasetId: 'ds_spatial123',
      objectType: 'matrix',
      displayName: 'sample_outs raw input',
      metadata: {},
    }));
    window.electronAPI.createSpatialSeuratPipelineJob = vi.fn(async () => ({
      id: 'job_spatial123',
      status: 'queued',
      jobType: 'spatial.seurat.v1',
      datasetId: 'ds_spatial123',
      analysisObjectId: 'ao_spatial_input',
    }));

    renderPipelineManager({
      currentWs: { ...currentWs, objects: [], selectedObjectIds: [] },
      datasetInfo: null,
    });

    fireEvent.click(await screen.findByRole('button', { name: /Spatial transcriptomics/i }));
    await waitFor(() => {
      expect(window.electronAPI.listDatasets).toHaveBeenCalledWith('proj_1', { fileType: 'visium_zip' });
    });
    expect(screen.getByTestId('seurat-pipeline-panel')).toHaveTextContent(/Xenium is not accepted/i);

    fireEvent.change(screen.getByTestId('seurat-pipeline-upload'), {
      target: { files: [new File(['zip'], 'sample_outs.zip', { type: 'application/zip' })] },
    });
    expect(await screen.findByText('sample_outs.zip')).toBeInTheDocument();
    expect(window.electronAPI.uploadDataset).toHaveBeenCalledWith(
      'proj_1',
      expect.any(File),
      expect.objectContaining({ supportedWorkflow: 'spatial.seurat.v1' }),
      'visium_zip'
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run pipeline' }));
    await waitFor(() => {
      expect(window.electronAPI.createProjectAnalysisObject).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          datasetId: 'ds_spatial123',
          metadata: expect.objectContaining({
            sourceType: 'classic_visium_dataset',
            supportedWorkflow: 'spatial.seurat.v1',
          }),
        })
      );
      expect(window.electronAPI.createSpatialSeuratPipelineJob).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          datasetId: 'ds_spatial123',
          analysisObjectId: 'ao_spatial_input',
        })
      );
    });
    // Spots carry several cells' worth of genes: no single-cell upper cap.
    const payload = window.electronAPI.createSpatialSeuratPipelineJob.mock.calls[0][1];
    expect(JSON.stringify(payload)).toMatch(/"maxFeaturesFilter":50000/);
    expect(JSON.stringify(payload)).toMatch(/"maxPercentMt":25/);
  });

  it('reuses the raw input the project already saved instead of creating another', async () => {
    window.electronAPI.listDatasets = vi.fn(async () => [{
      id: 'ds_spatial123', fileType: 'visium_zip', originalFilename: 'sample_outs.zip',
      uploadStatus: 'uploaded', validationStatus: 'valid',
    }]);
    window.electronAPI.listProjectAnalysisObjects = vi.fn(async () => [{
      id: 'ao_saved_input', projectId: 'proj_1', datasetId: 'ds_spatial123', objectType: 'matrix',
      displayName: 'sample_outs raw input', metadata: { source: 'dataset', scientific_output: false },
    }]);
    window.electronAPI.createProjectAnalysisObject = vi.fn();
    window.electronAPI.createSpatialSeuratPipelineJob = vi.fn(async () => ({
      id: 'job_spatial456', status: 'queued', jobType: 'spatial.seurat.v1',
      datasetId: 'ds_spatial123', analysisObjectId: 'ao_saved_input',
    }));

    renderPipelineManager({ currentWs: { ...currentWs, objects: [], selectedObjectIds: [] }, datasetInfo: null });
    fireEvent.click(await screen.findByRole('button', { name: /Spatial transcriptomics/i }));
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    const run = await screen.findByRole('button', { name: 'Run pipeline' });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await waitFor(() => {
      expect(window.electronAPI.createSpatialSeuratPipelineJob).toHaveBeenCalledWith(
        'proj_1', expect.objectContaining({ analysisObjectId: 'ao_saved_input' }));
    });
    expect(window.electronAPI.createProjectAnalysisObject).not.toHaveBeenCalled();
  });

  it('shows a run still waiting for the selected input when the page opens again', async () => {
    window.electronAPI.listDatasets = vi.fn(async () => [{
      id: 'ds_waiting1', fileType: '10x_h5', originalFilename: 'pbmc_ctrl.h5',
      uploadStatus: 'uploaded', validationStatus: 'valid',
    }]);
    window.electronAPI.listProjectJobs = vi.fn(async () => [
      { id: 'job_old', status: 'completed', jobType: 'seurat.pipeline.v1', createdAt: '2026-12-01T00:00:00Z' },
      { id: 'job_wait', status: 'queued', jobType: 'seurat.pipeline.v1', createdAt: '2026-12-06T00:00:00Z' },
    ]);
    window.electronAPI.getProjectJob = vi.fn(async () => ({
      id: 'job_wait', status: 'queued', jobType: 'seurat.pipeline.v1', datasetId: 'ds_waiting1', createdAt: '2026-12-06T00:00:00Z',
    }));
    window.electronAPI.getProjectJobLogs = vi.fn(async () => ({ logs: [] }));
    window.electronAPI.listProjectJobArtifacts = vi.fn(async () => []);

    renderPipelineManager({ currentWs: { ...currentWs, objects: [], selectedObjectIds: [] }, datasetInfo: null });
    expect(await screen.findByText('Run status')).toBeInTheDocument();
    expect(window.electronAPI.listProjectJobs).toHaveBeenCalledWith('proj_1', expect.objectContaining({ datasetId: 'ds_waiting1' }));
    expect(window.electronAPI.getProjectJob).toHaveBeenCalledWith('proj_1', 'job_wait');
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    expect(await screen.findByText(/A run is already waiting/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run pipeline' })).toBeDisabled();

    // Canceling it frees the page for another run.
    window.electronAPI.cancelProjectJob = vi.fn(async () => {
      window.electronAPI.getProjectJob.mockResolvedValue({
        id: 'job_wait', status: 'canceled', jobType: 'seurat.pipeline.v1', datasetId: 'ds_waiting1', createdAt: '2026-12-06T00:00:00Z',
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel run' }));
    expect(await screen.findByText('Canceled')).toBeInTheDocument();
    expect(window.electronAPI.cancelProjectJob).toHaveBeenCalledWith('proj_1', 'job_wait');
    expect(screen.getByText('This run ended without a result. Run the pipeline again to get one.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel run' })).not.toBeInTheDocument();
    expect(screen.queryByText(/A run is already waiting/)).not.toBeInTheDocument();
  });

  it('checks a file kept on a computer again and shows the new result', async () => {
    const refused = {
      id: 'ds_hd1', fileType: 'visium_zip', originalFilename: 'hd.zip', uploadStatus: 'uploaded',
      validationStatus: 'invalid', validationErrors: ['Older check refused this.'], storedOnRunnerId: 'run_1',
    };
    window.electronAPI.listDatasets = vi.fn(async () => [refused]);
    window.electronAPI.checkComputerDatasetAgain = vi.fn(async () => ({
      ...refused, validationStatus: 'valid', validationErrors: null, metadata: { spatial: { layout: 'visium_hd', binSizesUm: [8, 16] } },
    }));
    renderPipelineManager({ currentWs: { ...currentWs, objects: [], selectedObjectIds: [] }, datasetInfo: null });
    fireEvent.click(await screen.findByRole('button', { name: /Spatial transcriptomics/i }));
    expect((await screen.findAllByText('Older check refused this.')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(window.electronAPI.checkComputerDatasetAgain).toHaveBeenCalledWith('proj_1', 'ds_hd1'));
    expect(await screen.findByText(/Visium HD · 8 and 16 µm bins · Ready for analysis/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
  });

  it('removes an uploaded file after asking, and drops it from the list', async () => {
    const file = { id: 'ds_dup', fileType: 'visium_zip', originalFilename: 'duplicate.zip', uploadStatus: 'uploaded', validationStatus: 'valid' };
    let files = [file];
    window.electronAPI.listDatasets = vi.fn(async () => files);
    window.electronAPI.removeDataset = vi.fn(async () => { files = []; return { id: 'ds_dup', deleted: true }; });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderPipelineManager({ currentWs: { ...currentWs, objects: [], selectedObjectIds: [] }, datasetInfo: null });
    fireEvent.click(await screen.findByRole('button', { name: /Spatial transcriptomics/i }));
    const remove = await screen.findByRole('button', { name: 'Remove duplicate.zip' });
    fireEvent.click(remove);
    expect(window.electronAPI.removeDataset).not.toHaveBeenCalled();
    fireEvent.click(remove);
    await waitFor(() => expect(window.electronAPI.removeDataset).toHaveBeenCalledWith('proj_1', 'ds_dup'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove duplicate.zip' })).not.toBeInTheDocument());
    expect(confirm.mock.calls[0][0]).toMatch(/Remove duplicate\.zip from this project\?/);
    confirm.mockRestore();
  });

  it('uploads a supported 10x HDF5 dataset, launches seurat.pipeline.v1, and reaches durable DEG handoff', async () => {
    window.electronAPI.uploadDataset = vi.fn(async () => ({
      id: 'ds_abc123',
      fileType: 'tenx_h5',
      originalFilename: 'filtered_feature_bc_matrix.h5',
      uploadStatus: 'uploaded',
      validationStatus: 'pending',
    }));
    window.electronAPI.createProjectAnalysisObject = vi.fn(async () => ({
      id: 'ao_input123',
      projectId: 'proj_1',
      datasetId: 'ds_abc123',
      objectType: 'matrix',
      displayName: 'filtered_feature_bc_matrix raw input',
      metadata: { source: 'dataset', sourceType: 'tenx_h5_dataset' },
    }));
    window.electronAPI.createSeuratPipelineJob = vi.fn(async () => ({
      id: 'job_pipeline123',
      status: 'queued',
      jobType: 'seurat.pipeline.v1',
      datasetId: 'ds_abc123',
      analysisObjectId: 'ao_input123',
      parameters: { minCells: 3, minFeatures: 200 },
      createdAt: '2026-07-02T00:00:00.000Z',
    }));
    window.electronAPI.createProjectJob = vi.fn(async () => ({
      id: 'job_load123',
      status: 'queued',
      jobType: 'checkpoint.load.v1',
      analysisObjectId: 'ao_result123',
      parameters: {},
    }));
    window.electronAPI.getProjectJob = vi.fn(async (_projectId, jobId) => {
      if (jobId === 'job_load123') {
        return {
          id: 'job_load123',
          status: 'completed',
          jobType: 'checkpoint.load.v1',
          analysisObjectId: 'ao_result123',
          parameters: {},
        };
      }
      return {
        id: 'job_pipeline123',
        status: 'completed',
        jobType: 'seurat.pipeline.v1',
        datasetId: 'ds_abc123',
        analysisObjectId: 'ao_input123',
        resultAnalysisObjectId: 'ao_result123',
        parameters: { minCells: 3, minFeatures: 200 },
      };
    });
    window.electronAPI.getProjectAnalysisObject = vi.fn(async () => ({
      id: 'ao_result123',
      projectId: 'proj_1',
      datasetId: 'ds_abc123',
      objectType: 'seurat',
      displayName: 'Seurat pipeline result',
      metadata: { source: 'seurat.pipeline.v1', summary: { n_cells: 2700, n_features: 13714 } },
    }));
    window.electronAPI.getProjectJobLogs = vi.fn(async () => ({
      logs: [{ ts: '2026-07-02T00:01:00.000Z', level: 'info', message: 'Completed checkpoint vault/private/object.rds state_key user-1:obj-ao_result123' }],
    }));
    window.electronAPI.listProjectJobArtifacts = vi.fn(async () => [
      {
        id: 'artifact_summary',
        artifactType: 'object_summary',
        resultAnalysisObjectId: 'ao_result123',
        metadata: { summary: { cells: 2700, features: 13714, reductions: 'pca, umap' }, warnings: ['mitochondrial filter warning'] },
      },
      { id: 'artifact_checkpoint', artifactType: 'checkpoint', resultAnalysisObjectId: 'ao_result123' },
    ]);
    const onSelectAnalysisObject = vi.fn();
    const setActiveTab = vi.fn();

    const { container } = renderPipelineManager({
      currentWs: {
        ...currentWs,
        objects: [],
        selectedObjectIds: [],
      },
      datasetInfo: null,
      onSelectAnalysisObject,
      setActiveTab,
    });

    fireEvent.change(await screen.findByTestId('seurat-pipeline-upload'), {
      target: { files: [new File(['h5'], 'filtered_feature_bc_matrix.h5', { type: 'application/octet-stream' })] },
    });

    expect(await screen.findByText('filtered_feature_bc_matrix.h5')).toBeInTheDocument();
    expect(screen.getByTestId('seurat-pipeline-panel')).toHaveTextContent(/10x HDF5 · Ready for analysis/i);
    expect(screen.getByTestId('seurat-pipeline-panel')).not.toHaveTextContent(/ds_abc123|tenx_h5|uploaded \/ pending/i);
    expect(window.electronAPI.uploadDataset).toHaveBeenCalledWith(
      'proj_1',
      expect.any(File),
      expect.objectContaining({
        supportedWorkflow: 'seurat.pipeline.v1',
        supportedFormat: '10x Genomics filtered feature-barcode matrix HDF5 (.h5)',
      }),
      'tenx_h5'
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run pipeline' }));

    await waitFor(() => {
      expect(window.electronAPI.createProjectAnalysisObject).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          datasetId: 'ds_abc123',
          objectType: 'matrix',
          metadata: expect.objectContaining({
            sourceType: 'tenx_h5_dataset',
            supportedWorkflow: 'seurat.pipeline.v1',
          }),
        })
      );
      expect(window.electronAPI.createSeuratPipelineJob).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          datasetId: 'ds_abc123',
          analysisObjectId: 'ao_input123',
          params: expect.objectContaining({
            minCells: 3,
            minFeatures: 200,
            maxPercentMt: 20,
            normalizationMethod: 'LogNormalize',
            clusterResolution: 0.8,
          }),
        })
      );
    });
    expect(JSON.stringify(window.electronAPI.createProjectAnalysisObject.mock.calls)).not.toMatch(/storage|path|state/i);
    expect((await screen.findAllByText(/Dataset is ready/i)).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Open saved version/i })).toBeInTheDocument();
    expect(screen.getByText(/mitochondrial filter warning/i)).toBeInTheDocument();
    expect(container.textContent || '').not.toMatch(/vault\/private|state_key|user-1:obj/i);

    const degButton = screen.getByRole('button', { name: /Continue to marker analysis/i });
    expect(degButton).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Inspect this result step by step' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Open saved version/i }));
    await waitFor(() => {
      expect(window.electronAPI.createProjectJob).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          jobType: 'checkpoint.load.v1',
          analysisObjectId: 'ao_result123',
        })
      );
      expect(screen.getByRole('button', { name: /Continue to marker analysis/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: /Continue to marker analysis/i }));
    expect(onSelectAnalysisObject).toHaveBeenCalledWith('proj_1', 'ao_result123');
    expect(setActiveTab).toHaveBeenCalledWith('deg');
    fireEvent.click(screen.getByRole('button', { name: 'Inspect this result step by step' }));
    expect(onSelectAnalysisObject).toHaveBeenLastCalledWith('proj_1', 'ao_result123');
    expect(setActiveTab).toHaveBeenLastCalledWith('qc');

    window.electronAPI.createSeuratPipelineJob.mockResolvedValueOnce({ id: 'job_second', status: 'queued' });
    window.electronAPI.getProjectJob.mockResolvedValueOnce({ id: 'job_second', status: 'completed', resultAnalysisObjectId: 'ao_result_second' });
    window.electronAPI.getProjectAnalysisObject.mockResolvedValueOnce({ id: 'ao_result_second', projectId: 'proj_1', objectType: 'seurat' });
    fireEvent.click(screen.getByRole('button', { name: 'Run pipeline' }));
    await waitFor(() => expect(window.electronAPI.getProjectAnalysisObject).toHaveBeenLastCalledWith('proj_1', 'ao_result_second'));
    expect(screen.getByRole('button', { name: 'Inspect this result step by step' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Continue to marker analysis/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Open saved version/i })).toBeEnabled();
  });

  it('uploads multiple durable sample files and launches a condition-aware Seurat preparation job', async () => {
    let uploadIndex = 0;
    window.electronAPI.uploadDataset = vi.fn(async (_projectId, file) => {
      uploadIndex += 1;
      return {
        id: `ds_multi${uploadIndex}`,
        fileType: 'tenx_h5',
        originalFilename: file.name,
        uploadStatus: 'uploaded',
        validationStatus: 'pending', // the server leaves 10x HDF5 pending until the worker reads it
      };
    });
    window.electronAPI.createProjectAnalysisObject = vi.fn(async (_projectId, payload) => ({
      id: 'ao_multi_input',
      projectId: 'proj_1',
      datasetId: payload.datasetId,
      objectType: 'matrix',
      displayName: 'Primary multi-sample input',
      metadata: payload.metadata,
    }));
    window.electronAPI.createMultiSampleSeuratPipelineJob = vi.fn(async (_projectId, payload) => ({
      id: 'job_multi',
      status: 'queued',
      jobType: 'seurat.multisample.v1',
      datasetId: payload.samples[0].datasetId,
      analysisObjectId: payload.analysisObjectId,
      parameters: payload,
      createdAt: '2026-08-11T00:00:00.000Z',
    }));
    window.electronAPI.getProjectJob = vi.fn(async () => ({
      id: 'job_multi',
      status: 'queued',
      jobType: 'seurat.multisample.v1',
      datasetId: 'ds_multi1',
      analysisObjectId: 'ao_multi_input',
      createdAt: '2026-08-11T00:00:00.000Z',
    }));
    window.electronAPI.getProjectJobLogs = vi.fn(async () => ({ logs: [] }));
    window.electronAPI.listProjectJobArtifacts = vi.fn(async () => []);

    renderPipelineManager({
      currentWs: { ...currentWs, objects: [], selectedObjectIds: [] },
      datasetInfo: null,
    });

    // Choosing several files switches to the several-samples mode by itself.
    expect(await screen.findByRole('button', { name: 'Single-cell RNA, several samples' })).toHaveAttribute('aria-pressed', 'false');
    const files = [
      new File(['h5'], 'control_1.h5'),
      new File(['h5'], 'control_2.h5'),
      new File(['h5'], 'treated_1.h5'),
      new File(['h5'], 'treated_2.h5'),
    ];
    fireEvent.change(screen.getByTestId('seurat-pipeline-upload'), { target: { files } });

    expect(await screen.findByText('control_1.h5')).toBeInTheDocument();
    expect(await screen.findByText('treated_2.h5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Single-cell RNA, several samples' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('Condition for control_1.h5'), { target: { value: 'control' } });
    fireEvent.change(screen.getByLabelText('Condition for control_2.h5'), { target: { value: 'control' } });
    fireEvent.change(screen.getByLabelText('Condition for treated_1.h5'), { target: { value: 'treated' } });
    fireEvent.change(screen.getByLabelText('Condition for treated_2.h5'), { target: { value: 'treated' } });

    expect(screen.getByText(/Each condition has at least two samples/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Donor code for control_1.h5')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also record donor and batch' }));
    fireEvent.change(screen.getByLabelText('Donor code for control_1.h5'), { target: { value: 'donor/1' } });
    expect(screen.queryByRole('button', { name: 'Continue step by step' })).toBeNull();
    expect(screen.getByText(/donors and batches must be 1-80 characters/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Donor code for control_1.h5'), { target: { value: 'donor_1' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    const launch = screen.getByRole('button', { name: 'Run pipeline' });
    expect(launch).toBeEnabled();
    fireEvent.click(launch);

    await waitFor(() => {
      expect(window.electronAPI.createProjectAnalysisObject).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          datasetId: 'ds_multi1',
          metadata: expect.objectContaining({
            sourceType: 'tenx_h5_multisample_dataset',
            supportedWorkflow: 'seurat.multisample.v1',
          }),
        })
      );
      expect(window.electronAPI.createMultiSampleSeuratPipelineJob).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          analysisObjectId: 'ao_multi_input',
          samples: [
            expect.objectContaining({ datasetId: 'ds_multi1', sampleName: 'control_1', conditionName: 'control' }),
            expect.objectContaining({ datasetId: 'ds_multi2', sampleName: 'control_2', conditionName: 'control' }),
            expect.objectContaining({ datasetId: 'ds_multi3', sampleName: 'treated_1', conditionName: 'treated' }),
            expect.objectContaining({ datasetId: 'ds_multi4', sampleName: 'treated_2', conditionName: 'treated' }),
          ],
        })
      );
    });
  });

  it('does not count a re-uploaded file as a second sample', async () => {
    let uploadIndex = 0;
    window.electronAPI.uploadDataset = vi.fn(async (_projectId, file) => {
      uploadIndex += 1;
      return {
        id: `ds_dup${uploadIndex}`,
        fileType: 'tenx_h5',
        originalFilename: file.name,
        sha256: `sha_${file.name}`,
        uploadStatus: 'uploaded',
        validationStatus: 'pending',
      };
    });
    renderPipelineManager({ currentWs: { ...currentWs, objects: [], selectedObjectIds: [] }, datasetInfo: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Single-cell RNA, several samples' }));
    const upload = screen.getByTestId('seurat-pipeline-upload');
    fireEvent.change(upload, { target: { files: [new File(['a'], 'a.h5'), new File(['b'], 'b.h5')] } });
    expect(await screen.findByLabelText('Condition for b.h5')).toBeInTheDocument();
    fireEvent.change(upload, { target: { files: [new File(['a'], 'a.h5')] } });
    await waitFor(() => expect(window.electronAPI.uploadDataset).toHaveBeenCalledTimes(3));
    // The second copy is listed but not selected, so the design still has two samples.
    await waitFor(() => expect(screen.getAllByText('a.h5')).toHaveLength(2));
    expect(screen.getAllByRole('combobox', { name: /^Condition for a\.h5$/ })).toHaveLength(1);
    expect(screen.getByText(/2 selected samples/)).toBeInTheDocument();

    // Selecting it by hand is caught before the run can start.
    const boxes = screen.getAllByRole('checkbox', { name: /a\.h5/ });
    fireEvent.click(boxes.find(box => !box.checked));
    expect(await screen.findByText(/identical contents: a\.h5, a\.h5/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Run whole pipeline' }));
    expect(screen.getByRole('button', { name: 'Run pipeline' })).toBeDisabled();
  });
});

describe('summaryDisplayEntries', () => {
  it('labels scalar run-summary values and drops nested diagnostics', () => {
    expect(summaryDisplayEntries({
      completedStage: 'umap', diagnostics: { qc: { kept: 1 } }, nCells: 2638, reductions: ['pca', 'umap'], warnings: [{ a: 1 }],
    })).toEqual([
      ['completedStage', 'Completed stage', 'UMAP'],
      ['nCells', 'Cells', '2,638'],
      ['reductions', 'Reductions', 'pca, umap'],
    ]);
    expect(summaryDisplayEntries({ completedStage: 'qc', percentMtAvailable: true })).toEqual([
      ['completedStage', 'Completed stage', 'Quality control'],
      ['percentMtAvailable', 'Mitochondrial genes found', 'Yes'],
    ]);
    expect(summaryDisplayEntries({ nCells: 2620, preFilterCells: 2695, nVariableFeatures: 2000 }, true)).toEqual([
      ['nCells', 'Spots', '2,620'],
      ['preFilterCells', 'Spots before QC', '2,695'],
      ['nVariableFeatures', 'Variable genes', '2,000'],
    ]);
    expect(summaryDisplayEntries(null)).toEqual([]);
  });
});
