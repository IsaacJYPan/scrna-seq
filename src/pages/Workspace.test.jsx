import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Workspace from './Workspace';

const baseWorkspace = {
  id: 'ws-personal-1',
  name: 'Personal Workspace',
  type: 'personal',
  projects: [],
  objects: [],
  selectedProjectId: null,
  selectedObjectIds: [],
  activeBranch: 'main',
  branches: { main: null },
};

function renderWorkspace(overrides = {}) {
  const props = {
    callApi: vi.fn(),
    datasetInfo: null,
    setDataVersion: vi.fn(),
    openProvenance: vi.fn(),
    currentWs: baseWorkspace,
    updateActiveWorkspace: vi.fn(),
    workspaces: [baseWorkspace],
    setWorkspaces: vi.fn(),
    activeWsIndex: 0,
    setActiveWsIndex: vi.fn(),
    resetPipelineAfterSubset: vi.fn(),
    setActiveTab: vi.fn(),
    userEmail: 'scientist@example.com',
    pipelineState: { qc: false, normalize: false, pca: false, cluster: false, umap: false },
    sessionReady: true,
    rSessionId: 'mock-session',
    backendModelStatus: { projectsLoading: false, objectsLoading: false, error: null },
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn(),
    onCreateAnalysisObjectForLoad: vi.fn(),
    onAnalysisObjectLoaded: vi.fn(),
    onSelectAnalysisObject: vi.fn(),
    ...overrides,
  };
  const view = render(<Workspace {...props} />);
  return { ...view, props };
}

describe('Workspace backend-backed project/object UI', () => {
  beforeEach(() => {
    window.electronAPI = {
      apiRequest: vi.fn(async () => ({
        result: { cells: 2700, features: 13714, genes: 13714, density: 2.4 },
      })),
      listDatasets: vi.fn(async () => []),
      uploadDataset: vi.fn(),
      createSeuratPipelineJob: vi.fn(),
      getProjectJob: vi.fn(),
      getProjectJobLogs: vi.fn(),
      listProjectJobArtifacts: vi.fn(),
    };
  });

  afterEach(() => {
    delete window.electronAPI;
    vi.restoreAllMocks();
  });

  const workspaceWithAnalysis = {
    ...baseWorkspace,
    projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner' }],
    selectedProjectId: 'proj_1',
    objects: [{ id: 'local_1', projectId: 'proj_1', name: 'PBMC 3k', cells: 2700, features: 13714, timestamp: '2026-01-01', liveState: 'attached' }],
    selectedObjectIds: ['local_1'],
  };

  it('renames the active project for owners and hides the control for viewers', async () => {
    const onRenameProject = vi.fn(async () => {});
    const { unmount } = renderWorkspace({ currentWs: workspaceWithAnalysis, onRenameProject });
    fireEvent.click(screen.getByRole('button', { name: 'Rename project' }));
    const input = screen.getByRole('textbox', { name: 'New project name' });
    expect(input).toHaveValue('PBMC Project');
    fireEvent.change(input, { target: { value: '  PBMC atlas  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(onRenameProject).toHaveBeenCalledWith('proj_1', 'PBMC atlas'));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'New project name' })).not.toBeInTheDocument());
    unmount();
    renderWorkspace({
      currentWs: { ...workspaceWithAnalysis, projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'viewer' }] },
      onRenameProject,
    });
    expect(screen.queryByRole('button', { name: 'Rename project' })).not.toBeInTheDocument();
  });

  it('starts the new project form empty after it is cancelled and returns focus to its button', () => {
    renderWorkspace({ currentWs: workspaceWithAnalysis });
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Draft' } });
    fireEvent.keyDown(screen.getByLabelText('Project name'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'New project' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(screen.getByLabelText('Project name')).toHaveValue('');
  });

  it('refuses a project name another project already uses', () => {
    const onRenameProject = vi.fn(async () => {});
    renderWorkspace({ currentWs: { ...workspaceWithAnalysis, projects: [...workspaceWithAnalysis.projects, { id: 'proj_2', name: 'Lung atlas', role: 'owner' }] }, onRenameProject });
    fireEvent.click(screen.getByRole('button', { name: 'Rename project' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New project name' }), { target: { value: ' lung ATLAS ' } });
    expect(screen.getByText('Another project already has this name.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save name' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New project name' }), { key: 'Enter' });
    expect(onRenameProject).not.toHaveBeenCalled();
  });

  it('shows why a rename failed', async () => {
    renderWorkspace({ currentWs: workspaceWithAnalysis, onRenameProject: vi.fn(async () => { throw new Error('boom'); }) });
    fireEvent.click(screen.getByRole('button', { name: 'Rename project' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New project name' }), { target: { value: 'New name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('keeps analysis actions open when the pointer leaves the row and closes with Escape', () => {
    renderWorkspace({ currentWs: workspaceWithAnalysis });
    const trigger = screen.getByRole('button', { name: 'Object options' });
    fireEvent.click(trigger);
    const inspect = screen.getByRole('button', { name: 'Inspect Data' });
    expect(inspect.closest('div[aria-labelledby]')?.parentElement).toBe(document.body);
    fireEvent.mouseLeave(screen.getByRole('group', { name: /Dataset PBMC 3k/ }));
    expect(inspect).toBeVisible();
    inspect.focus();
    fireEvent.keyDown(inspect, { key: 'Escape' });
    expect(inspect).not.toBeVisible();
    expect(trigger).toHaveFocus();
  });

  it('cancels a pending delete when actions are dismissed and closes after inspecting', () => {
    const { props } = renderWorkspace({ currentWs: workspaceWithAnalysis });
    const trigger = screen.getByRole('button', { name: 'Object options' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Object' }));
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeVisible();
    fireEvent.pointerDown(document.body);
    fireEvent.click(trigger);
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Data' }));
    expect(props.setActiveTab).toHaveBeenCalledWith('inspect');
    expect(screen.queryByRole('button', { name: 'Inspect Data' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('moves focus to the saved-analysis heading after deleting the final analysis', () => {
    const view = renderWorkspace({ currentWs: workspaceWithAnalysis });
    fireEvent.click(screen.getByRole('button', { name: 'Object options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Object' }));
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    confirm.focus(); fireEvent.click(confirm);
    const update = view.props.updateActiveWorkspace.mock.calls.at(-1)[0];
    expect(update.objects).toEqual([]);
    view.rerender(<Workspace {...view.props} currentWs={{ ...workspaceWithAnalysis, ...update }} />);
    expect(screen.getByRole('heading', { name: 'Datasets' })).toHaveFocus();
  });

  it('does not show a fake Default Project when no projects exist', () => {
    renderWorkspace();

    expect(screen.getByText(/No projects yet. Create one to start adding datasets./i)).toBeInTheDocument();
    expect(screen.queryByText('Default Project')).not.toBeInTheDocument();
    expect(screen.queryByText('proj-default')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add dataset/i })).not.toBeInTheDocument();
  });

  it('offers one create button when there are no projects', () => {
    renderWorkspace();
    expect(screen.getAllByRole('button', { name: /project/i }).map((b) => b.textContent)).toEqual(['Create project']);
  });

  it('shows a failed project creation next to the form instead of in a browser alert', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    renderWorkspace({ onCreateProject: vi.fn(async () => { throw new Error('boom'); }) });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Walkthrough' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The project could not be created. Please try again.');
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('names an uploaded file that has not been analysed and offers the workflow', async () => {
    window.electronAPI.listDatasets = vi.fn(async () => [{ id: 'ds_1', fileType: 'tenx_h5', originalFilename: 'pbmc_1k_v3.h5' }]);
    const { props } = renderWorkspace({ currentWs: { ...baseWorkspace, projects: [{ id: 'proj_1', name: 'PBMC', role: 'owner' }], selectedProjectId: 'proj_1' } });
    expect(await screen.findByText('pbmc_1k_v3.h5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run Seurat workflow' }));
    expect(props.setActiveTab).toHaveBeenCalledWith('pipeline-manager');
  });

  it('keeps analysis creation controls read-only for project viewers', () => {
    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'Shared Project', role: 'viewer', isBackendProject: true }],
        selectedProjectId: 'proj_1',
      },
    });

    expect(screen.getAllByRole('button', { name: /Add dataset/i })).toHaveLength(1);
    for (const button of screen.getAllByRole('button', { name: /Add dataset/i })) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(screen.getAllByText(/project role is read-only/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Load analysis/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: /Add dataset/i })).not.toBeInTheDocument();
  });

  it('shows datasets returned for the selected project after refresh', () => {
    const { container } = renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
        objects: [{
          id: 'ao_abc123',
          projectId: 'proj_1',
          name: 'PBMC 3k',
          objectType: 'seurat',
          cells: 2700,
          features: 13714,
          source: 'pbmc3k_demo',
          timestamp: '2026-06-30T00:00:00.000Z',
          isBackendAnalysisObject: true,
          liveState: 'unknown',
        }],
        selectedObjectIds: ['ao_abc123'],
      },
    });

    expect(screen.getAllByText('PBMC Project').length).toBeGreaterThan(0);
    expect(screen.getAllByText('PBMC 3k').length).toBeGreaterThan(0);
    // The displayed dataset's size is shown once, in the summary above its card.
    expect(screen.getByLabelText('Dataset summary')).toHaveTextContent('2,700');
    expect(screen.getByRole('region', { name: 'Current analysis' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Datasets 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload PBMC demo' })).toBeEnabled();
    expect(screen.queryByText(/No Objects in Project/i)).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/ao_abc123|pbmc3k_demo|DB-backed|Live R/i);
  });

  it('lists the latest version of each line of work and keeps earlier ones in the history', () => {
    const input = (id, name) => ({
      id, projectId: 'proj_1', name, objectType: 'seurat', source: 'dataset', timestamp: '2026-06-30T00:00:00.000Z',
      isBackendAnalysisObject: true, liveState: 'unknown', metadata: { source: 'dataset', scientific_output: false },
    });
    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'Spatial', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
        objects: [
          input('ao_used', 'sectionA raw input'),
          input('ao_fresh', 'sectionB raw input'),
          { id: 'ao_result', projectId: 'proj_1', name: 'Spatial result', objectType: 'seurat', cells: 576, features: 500,
            parentObjId: 'ao_used', timestamp: '2026-06-30T00:00:00.000Z', isBackendAnalysisObject: true, liveState: 'attached' },
        ],
        selectedObjectIds: ['ao_result'],
      },
    });
    expect(screen.queryByText('sectionA raw input')).not.toBeInTheDocument();
    expect(screen.getByText('Input file · not analyzed yet')).toBeInTheDocument();
    expect(screen.getByText(/1 earlier version is kept in the history/)).toBeInTheDocument();
  });

  it('shows workspace readiness without exposing runtime implementation state', () => {
    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
        objects: [{
          id: 'ao_live123',
          projectId: 'proj_1',
          name: 'Attached PBMC',
          objectType: 'seurat',
          cells: 2700,
          features: 13714,
          timestamp: '2026-06-30T00:00:00.000Z',
          isBackendAnalysisObject: true,
          liveState: 'attached',
        }],
        selectedObjectIds: ['ao_live123'],
      },
      pipelineState: { qc: true, normalize: false, pca: false, cluster: false, umap: false },
    });

    expect(screen.getAllByText(/Open now/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Open Normalize' })).toBeEnabled();
    expect(screen.getByText(/Your live workspace is private/i)).toBeInTheDocument();
  });

  it('does not treat an unselected project object as the active workflow object', () => {
    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
        objects: [{
          id: 'ao_unselected',
          projectId: 'proj_1',
          name: 'Unselected PBMC',
          objectType: 'seurat',
          cells: 2700,
          features: 13714,
          isBackendAnalysisObject: true,
          liveState: 'unknown',
        }],
        selectedObjectIds: [],
      },
    });

    expect(screen.getByText(/No dataset selected/i)).toBeInTheDocument();
    expect(screen.getByText(/Select a dataset from the project list below/i)).toBeInTheDocument();
    expect(screen.queryByText(/Data Info: Unselected PBMC/i)).not.toBeInTheDocument();
  });

  it('creates a backend analysis object before PBMC demo load and calls R with that verified object ID', async () => {
    const onCreateAnalysisObjectForLoad = vi.fn(async () => ({
      id: 'ao_demo123',
      projectId: 'proj_1',
      objectType: 'seurat',
      displayName: 'PBMC_3k_Tutorial',
      metadata: { sourceType: 'pbmc3k_demo' },
    }));
    const onAnalysisObjectLoaded = vi.fn();

    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
      },
      onCreateAnalysisObjectForLoad,
      onAnalysisObjectLoaded,
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Add dataset/i })[0]);
    // Server-dependent sources wait for the server's answer before they can be chosen.
    await waitFor(() => expect(screen.getByRole('button', { name: /PBMC 3k Demo Dataset/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /PBMC 3k Demo Dataset/i }));

    await waitFor(() => {
      expect(onCreateAnalysisObjectForLoad).toHaveBeenCalledWith({
        projectId: 'proj_1',
        displayName: 'PBMC_3k_Tutorial',
        sourceType: 'pbmc3k_demo',
        metadata: { minCells: 3, minFeatures: 200 },
      });
    });
    expect(window.electronAPI.apiRequest).toHaveBeenCalledWith(
      '/load-data?min_cells=3&min_features=200',
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Object-ID': 'ao_demo123' }),
      })
    );
    await waitFor(() => {
      expect(onAnalysisObjectLoaded).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({ id: 'ao_demo123', displayName: 'PBMC_3k_Tutorial' }),
        expect.objectContaining({ cells: 2700, features: 13714 })
      );
    });
  });

  it('grays out the PBMC demo when its data is not installed', async () => {
    window.electronAPI.apiRequest.mockImplementation(async () => ({ status: 'ok', datasets: { pbmc3k: false } }));
    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
      },
    });
    fireEvent.click(screen.getAllByRole('button', { name: /Add dataset/i })[0]);
    // An unavailable demo moves out of the way, under More sources.
    await waitFor(() => expect(screen.queryByRole('button', { name: /PBMC 3k Demo Dataset/i })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /More sources and options/i }));
    expect(screen.getByRole('button', { name: /PBMC 3k Demo Dataset/i })).toBeDisabled();
    expect(screen.getByText(/demo data is not installed/i)).toBeInTheDocument();
  });

  it('grays out opening .rds files when the server has it turned off', async () => {
    window.electronAPI.apiRequest.mockImplementation(async () => ({ status: 'ok', datasets: { pbmc3k: true }, rds_load: [false] }));
    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
      },
      deploymentPolicy: { legacyLocalImportsEnabled: true },
    });
    fireEvent.click(screen.getAllByRole('button', { name: /Add dataset/i })[0]);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Seurat object \(\.rds\)/i })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /More sources and options/i }));
    expect(screen.getByRole('button', { name: /Seurat object \(\.rds\)/i })).toBeDisabled();
    expect(screen.getByText(/can run code when it is opened/i)).toBeInTheDocument();
  });

  it('surfaces a failed PBMC live load as a recoverable selected object', async () => {
    const onCreateAnalysisObjectForLoad = vi.fn(async () => ({
      id: 'ao_failed123',
      projectId: 'proj_1',
      objectType: 'seurat',
      displayName: 'PBMC_3k_Tutorial',
      metadata: { sourceType: 'pbmc3k_demo' },
    }));
    const onAnalysisObjectLoadFailed = vi.fn();
    window.electronAPI.apiRequest.mockImplementation(async (endpoint) => (
      String(endpoint).startsWith('/load-data')
        ? { error: 'C:\\private\\Rscript.exe failed for job_unsafe_123' }
        : { status: 'ok', datasets: { pbmc3k: true } }
    ));

    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
      },
      onCreateAnalysisObjectForLoad,
      onAnalysisObjectLoadFailed,
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Add dataset/i })[0]);
    // Server-dependent sources wait for the server's answer before they can be chosen.
    await waitFor(() => expect(screen.getByRole('button', { name: /PBMC 3k Demo Dataset/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /PBMC 3k Demo Dataset/i }));

    await waitFor(() => {
      expect(onAnalysisObjectLoadFailed).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({ id: 'ao_failed123' })
      );
    });
    expect(screen.getByText(/PBMC demo could not be opened/i)).toBeInTheDocument();
    expect(screen.queryByText(/private\\Rscript|job_unsafe/i)).not.toBeInTheDocument();
  });

  it('retries the selected PBMC demo with the same verified object ID', async () => {
    const onCreateAnalysisObjectForLoad = vi.fn();
    const onAnalysisObjectLoaded = vi.fn();
    renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
        objects: [{
          id: 'ao_demo123',
          projectId: 'proj_1',
          ownerUserId: 7,
          name: 'PBMC_3k_Tutorial',
          objectType: 'seurat',
          source: 'pbmc3k_demo',
          metadata: { sourceType: 'pbmc3k_demo', minCells: 3, minFeatures: 200 },
          isBackendAnalysisObject: true,
          liveState: 'unknown',
        }],
        selectedObjectIds: ['ao_demo123'],
      },
      userId: 7,
      onCreateAnalysisObjectForLoad,
      onAnalysisObjectLoaded,
    });

    fireEvent.click(screen.getByRole('button', { name: /Reload PBMC demo/i }));

    await waitFor(() => {
      expect(window.electronAPI.apiRequest).toHaveBeenCalledWith(
        '/load-data?min_cells=3&min_features=200',
        expect.objectContaining({ headers: { 'X-Object-ID': 'ao_demo123' } })
      );
    });
    expect(onCreateAnalysisObjectForLoad).not.toHaveBeenCalled();
    expect(onAnalysisObjectLoaded).toHaveBeenCalledWith(
      'proj_1',
      expect.objectContaining({ id: 'ao_demo123' }),
      expect.objectContaining({ cells: 2700, features: 13714 })
    );
  });

  it('routes curated PBMC guests to saved checkpoint restore without calling the raw loader', () => {
    const { props } = renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'Curated demo', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
        objects: [{ id: 'ao_curated', projectId: 'proj_1', ownerUserId: 7,
          name: 'PBMC3k tutorial', source: 'pbmc3k_demo', liveState: 'unknown',
          isBackendAnalysisObject: true, metadata: { sourceType: 'pbmc3k_demo', curatedDemo: true } }],
        selectedObjectIds: ['ao_curated'],
      },
      userId: 7,
      deploymentPolicy: { demoMode: true },
    });
    expect(screen.queryByRole('button', { name: /Reload PBMC demo/i })).not.toBeInTheDocument();
    expect(screen.getByText(/restore this dataset/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open Runs & Results', exact: true })[0]);
    expect(props.setActiveTab).toHaveBeenCalledWith('history');
    expect(window.electronAPI.apiRequest).not.toHaveBeenCalled();
    expect(props.onCreateAnalysisObjectForLoad).not.toHaveBeenCalled();
  });

  it('routes production imports to the durable Pipeline Manager and hides blocked local loaders', async () => {
    const { props } = renderWorkspace({
      currentWs: {
        ...baseWorkspace,
        projects: [{ id: 'proj_1', name: 'PBMC Project', role: 'owner', isBackendProject: true }],
        selectedProjectId: 'proj_1',
      },
      deploymentPolicy: {
        legacyLocalImportsEnabled: false,
        legacyLiveMutationToolsEnabled: false,
      },
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Add dataset/i })[0]);
    await waitFor(() => expect(screen.getByRole('button', { name: /PBMC 3k Demo Dataset/i })).toBeEnabled());
    expect(screen.getByRole('button', { name: /Upload 10x .h5 files/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /10x folder on this computer/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Several 10x folders/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Seurat RDS Object/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /H5AD \/ H5Seurat/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /More sources and options/i }));
    expect(screen.queryByRole('button', { name: /10x folder on this computer/i })).not.toBeInTheDocument();
    expect(screen.getByText('Keep genes found in at least')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Upload 10x .h5 files/i }));
    expect(props.setActiveTab).toHaveBeenCalledWith('pipeline-manager');
  });

});
