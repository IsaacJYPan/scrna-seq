import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AgentWorkflows, { runningFor } from './AgentWorkflows';

const release = {
  id: 'rel_1', key: 'seurat-qc-cluster', version: '1', title: 'Seurat QC', jobType: 'seurat.pipeline.v1', digest: 'a'.repeat(64),
  handler: [{ path: 'backend/seuratPipeline.js', sha256: 'b'.repeat(64) }],
  parameterSchema: { clusterResolution: { type: 'number', min: 0.01, max: 10, default: 0.8 },
    normalizationMethod: { type: 'enum', values: ['LogNormalize', 'SCTransform'], default: 'LogNormalize' } },
  resources: { cpus: 1, memoryMiB: 8192, maxWallSeconds: 3600 }, inputs: [], outputs: [], approval: null,
  selectableMetrics: [
    { key: 'nClusters', label: 'clusters', kind: 'descriptive' },
    { key: 'postFilterCells', label: 'cells kept after QC', kind: 'quality' },
  ],
};
const run = {
  id: 'run_1', studyId: 'study_1', studyName: 'Sweep', trialNumber: 1, agent: { displayName: 'Runner' },
  choices: { clusterResolution: 0.5 }, reservation: { cpuSeconds: 3600 }, state: 'candidate_ready', acceptance: 'none',
};

describe('AgentWorkflows', () => {
  beforeEach(() => {
    window.electronAPI = {
      listWorkflowReleases: vi.fn(async () => ({ canApprove: true, releases: [release] })),
      listStudies: vi.fn(async () => ({ studies: [{ id: 'study_1', name: 'Sweep', status: 'open', variations: { clusterResolution: [0.5, 0.8] }, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: 'run_0' }] })),
      listAgentRuns: vi.fn(async () => ({ runs: [run] })),
      listDatasets: vi.fn(async () => [{ id: 'ds_1', originalFilename: 'pbmc.h5', uploadStatus: 'uploaded' }]),
      approveWorkflowRelease: vi.fn(async () => ({})),
      createStudy: vi.fn(async () => ({})),
      acceptAgentRun: vi.fn(async () => ({})),
    };
  });
  afterEach(() => { delete window.electronAPI; vi.restoreAllMocks(); });

  it('finishes loading under StrictMode, which mounts components twice in development', async () => {
    render(<React.StrictMode><AgentWorkflows projectId="proj_1" role="owner" /></React.StrictMode>);
    expect(await screen.findByRole('button', { name: /approve this exact release/i })).toBeInTheDocument();
  });

  it('warns when the running R differs from the pinned runtime, and stays quiet when it matches', async () => {
    window.electronAPI.getWorkflowRuntime = vi.fn(async () => ({ status: 'differs', rVersion: null, added: ['presto 1.0.0'], removed: [], changed: [] }));
    const { unmount } = render(<AgentWorkflows projectId="proj_1" role="owner" />);
    expect(await screen.findByText(/analysis R has changed since its runtime was pinned/i)).toBeInTheDocument();
    expect(screen.getByText(/installed presto 1\.0\.0/)).toBeInTheDocument();
    unmount();
    window.electronAPI.getWorkflowRuntime = vi.fn(async () => ({ status: 'match' }));
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    await screen.findByRole('button', { name: /approve this exact release/i });
    expect(screen.queryByText(/runtime was pinned/i)).not.toBeInTheDocument();
  });

  it('keeps a release in place when it is approved, so the next row does not move under the pointer', async () => {
    const second = { ...release, id: 'rel_2', key: 'markers', title: 'Markers', digest: 'c'.repeat(64) };
    let approvedIds = [];
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: true,
      releases: [release, second].map(r => ({ ...r, approval: approvedIds.includes(r.id) ? { approvedAt: 'now' } : null })) }));
    window.electronAPI.approveWorkflowRelease = vi.fn(async (_p, id) => { approvedIds = [...approvedIds, id]; return {}; });
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    const titles = () => screen.getAllByText(/^(Seurat QC|Markers)$/).filter(el => el.tagName !== 'OPTION').map(el => el.textContent.split(' v1')[0]);
    await screen.findByText('Markers');
    expect(titles()).toEqual(['Seurat QC', 'Markers']);
    fireEvent.click(screen.getAllByRole('button', { name: /approve this exact release/i })[1]);
    await waitFor(() => expect(window.electronAPI.listWorkflowReleases).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /approve this exact release/i })).toHaveLength(1));
    expect(titles()).toEqual(['Seurat QC', 'Markers']);
  });

  it('opens on the approved releases when some are approved, and keeps closed studies folded away', async () => {
    const second = { ...release, id: 'rel_2', key: 'markers', title: 'Markers', digest: 'c'.repeat(64) };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: true,
      releases: [{ ...release, approval: { id: 'wfa_1', approvedAt: 'now' } }, { ...second, approval: null }] }));
    const listed = await window.electronAPI.listStudies('proj_1');
    const open = listed.studies[0];
    window.electronAPI.listStudies = vi.fn(async () => ({ ...listed, studies: [{ ...open, id: 'study_old', name: 'Old study', status: 'closed' }, open] }));
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    await screen.findByText(/Closed studies \(1\)/);
    expect(screen.queryByRole('button', { name: /approve this exact release/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Approved' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByRole('button', { name: /approve this exact release/i })).toHaveLength(1);
  });

  it('approves the exact reviewed digest', async () => {
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    fireEvent.click(await screen.findByRole('button', { name: /approve this exact release/i }));
    await waitFor(() => expect(window.electronAPI.approveWorkflowRelease).toHaveBeenCalledWith('proj_1', 'rel_1', 'a'.repeat(64)));
  });

  it('accepts a candidate against the currently accepted baseline', async () => {
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.click(await screen.findByRole('button', { name: /accept this result/i }));
    await waitFor(() => expect(window.electronAPI.acceptAgentRun).toHaveBeenCalledWith('proj_1', 'run_1', 'run_0'));
  });

  it('compares trials of a study side by side with their result metrics', async () => {
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [
      { ...run, id: 'run_2', trialNumber: 2, choices: { clusterResolution: 1.2 }, summary: { n_cells: 2638, n_clusters: 11, used_seed: 7 } },
      { ...run, summary: { n_cells: 2638, n_clusters: 7, used_seed: 7 } },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="viewer" />);
    const table = await screen.findByRole('table', { name: /trials for sweep/i });
    const rows = table.querySelectorAll('tbody tr');
    expect([...rows].map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^1.*0\.5.*2,638.*7/), expect.stringMatching(/^2.*1\.2.*2,638.*11/),
    ]);
    expect(table.textContent).toContain('Clusters');
    expect(table.textContent).not.toContain('Seed');
    expect(screen.queryByRole('button', { name: /accept this result/i })).not.toBeInTheDocument();
  });

  it('creates a follow-on study on the accepted result of a clustering study', async () => {
    const markers = { ...release, id: 'rel_2', key: 'seurat-markers', title: 'Markers', jobType: 'deg.find_markers.v1',
      inputs: [{ name: 'clustering', kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'] }],
      parameterSchema: { logfcThreshold: { type: 'number', min: 0, max: 10, default: 0.25 } }, approval: { id: 'wfa_2' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }, markers] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [
      { id: 'study_1', name: 'Sweep', releaseId: 'rel_1', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: 'run_1' },
      { id: 'study_3', name: 'Unaccepted', releaseId: 'rel_1', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: null },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'Markers' } });
    fireEvent.change(screen.getByLabelText('Approved release'), { target: { value: 'rel_2' } });
    expect(screen.queryByText('pbmc.h5')).not.toBeInTheDocument();
    const source = screen.getByLabelText(/^Builds on/);
    expect([...source.options].map((o) => o.textContent)).toEqual(['Choose a result…', 'Sweep']);
    expect(screen.getByRole('button', { name: /create study/i })).toBeDisabled();
    fireEvent.change(source, { target: { value: 'study_1' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({
      name: 'Markers', releaseId: 'rel_2', sourceStudyId: 'study_1' })));
    expect(window.electronAPI.createStudy.mock.calls[0][1].datasetIds).toBeUndefined();
  });

  it('offers the contrasts registered on the chosen saved result, and points to Study design when there are none', async () => {
    const de = { ...release, id: 'rel_de', key: 'condition-de', title: 'Condition DE', jobType: 'deg.condition.v1',
      inputs: [{ name: 'clustering', kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'] }],
      parameterSchema: { contrastId: { type: 'contrastId', required: true, role: 'design' } }, approval: { id: 'wfa_de' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }, de] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [], ownResults: [
      { analysisObjectId: 'ao_labeled', jobType: 'seurat.pipeline.v1', name: 'Labeled' },
      { analysisObjectId: 'ao_bare', jobType: 'seurat.pipeline.v1', name: 'Bare' },
    ] }));
    window.electronAPI.listConditionContrasts = vi.fn(async () => [
      { id: 'cc_1', analysisObjectId: 'ao_labeled', name: 'IFN vs control', numeratorConditionName: 'IFN', denominatorConditionName: 'control', cellTypeColumn: 'cell_type', status: 'valid' },
      { id: 'cc_bad', analysisObjectId: 'ao_labeled', name: 'Broken', numeratorConditionName: 'IFN', denominatorConditionName: 'IFN', cellTypeColumn: 'cell_type', status: 'invalid' },
    ]);
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'IFN response' } });
    fireEvent.change(screen.getByLabelText('Approved release'), { target: { value: 'rel_de' } });
    fireEvent.change(screen.getByLabelText(/^Builds on/), { target: { value: 'ao_bare' } });
    expect(screen.getByText(/No usable contrast on this result yet/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Builds on/), { target: { value: 'ao_labeled' } });
    const contrast = screen.getByLabelText('Contrast');
    expect([...contrast.options].map((o) => o.textContent)).toEqual(['Choose a contrast…', 'IFN vs control (by cell_type)']);
    fireEvent.change(contrast, { target: { value: 'cc_1' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({
      sourceAnalysisObjectId: 'ao_labeled', fixedParameters: { contrastId: 'cc_1' } })));
  });

  it('says why a study was refused, next to the button that asked', async () => {
    window.electronAPI.createStudy = vi.fn(async () => {
      throw Object.assign(new Error('The dataset behind this result has no recorded checksum, so its exact version cannot be pinned.'), { code: 'INPUT_NOT_PINNED' });
    });
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'Sweep 2' } });
    fireEvent.click(await screen.findByText('pbmc.h5'));
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('exact version cannot be pinned');
    expect(screen.getByRole('button', { name: /create study/i }).nextElementSibling).toBe(alert);
  });

  it('offers accepted studies of every source release of a multi-source follow-on release', async () => {
    const multi = { ...release, id: 'rel_m', key: 'seurat-multisample', title: 'Multi-sample', approval: { id: 'wfa_m' } };
    const workbench = { ...release, id: 'rel_w', key: 'study-workbench', title: 'Workbench', jobType: 'explore.summarize.v1',
      inputs: [{ name: 'clustering', kind: 'analysis_object', fromReleases: ['seurat-qc-cluster', 'seurat-multisample'] }],
      parameterSchema: { featureNames: { type: 'geneList' } }, approval: { id: 'wfa_w' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({
      canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }, multi, workbench],
    }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [
      { id: 'study_1', name: 'Single sweep', releaseId: 'rel_1', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: 'run_1' },
      { id: 'study_2', name: 'Donor sweep', releaseId: 'rel_m', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: 'run_2' },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'Investigate' } });
    fireEvent.change(screen.getByLabelText('Approved release'), { target: { value: 'rel_w' } });
    const source = screen.getByLabelText(/^Builds on/);
    expect([...source.options].map((o) => o.textContent)).toEqual(['Choose a result…', 'Single sweep', 'Donor sweep']);
    fireEvent.change(source, { target: { value: 'study_2' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({
      releaseId: 'rel_w', sourceStudyId: 'study_2' })));
  });

  it('offers fixed-choice variations as named checkboxes', async () => {
    const figures = { ...release, id: 'rel_f', key: 'standard-figures', title: 'Figures', jobType: 'explore.summarize.v1',
      inputs: [{ name: 'clustering', kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'] }],
      parameterSchema: { recipe: { type: 'enum', values: ['figure_umap', 'figure_dot', 'figure_qc'], default: 'figure_umap' } },
      approval: { id: 'wfa_f' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }, figures] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [
      { id: 'study_1', name: 'Sweep', releaseId: 'rel_1', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: 'run_1' },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'Figures' } });
    fireEvent.change(screen.getByLabelText('Approved release'), { target: { value: 'rel_f' } });
    fireEvent.change(screen.getByLabelText(/^Builds on/), { target: { value: 'study_1' } });
    fireEvent.change(screen.getByLabelText(/Parameter the agent may vary/), { target: { value: 'recipe' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dot plot' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'UMAP' }));
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({
      variations: { recipe: ['figure_umap', 'figure_dot'] } })));
  });

  it('shows the picture of a figure run on request', async () => {
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [
      { ...run, id: 'run_f1', release: { key: 'standard-figures' }, choices: { recipe: 'figure_dot' }, summary: { recipe: 'figure_dot' } },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="viewer" />);
    const table = await screen.findByRole('table', { name: /trials for sweep/i });
    expect(table.textContent).toContain('Dot plot');
    expect(table.textContent).not.toContain('figure_dot');
    fireEvent.click(screen.getByRole('button', { name: 'View figure' }));
    expect(screen.getByRole('img', { name: 'Figure from trial 1' }).getAttribute('src')).toMatch(/\/api\/projects\/proj_1\/agent-runs\/run_f1\/figure\.png$/);
    fireEvent.click(screen.getByRole('button', { name: 'Hide figure' }));
    expect(screen.queryByRole('img', { name: 'Figure from trial 1' })).not.toBeInTheDocument();
  });

  it('shows the figure of a multi-condition investigation run before it is accepted', async () => {
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [
      { ...run, id: 'run_c1', release: { key: 'study-workbench' }, choices: { recipe: 'study_composition' }, summary: {} },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="viewer" />);
    fireEvent.click(await screen.findByRole('button', { name: 'View figure' }));
    expect(screen.getByRole('img', { name: 'Figure from trial 1' }).getAttribute('src')).toMatch(/agent-runs\/run_c1\/figure\.png$/);
  });

  it('marks the runs of a closed study and puts the figure column first', async () => {
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [
      { id: 'study_1', name: 'Sweep', releaseId: 'rel_1', status: 'closed', variations: {}, maxTrials: 3, maxCpuSeconds: 10800 },
    ] }));
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [
      { ...run, id: 'run_c1', release: { key: 'study-workbench' }, choices: { featureNames: 'ISG15', recipe: 'study_expression' }, summary: {} },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="viewer" />);
    const table = await screen.findByRole('table', { name: /trials for sweep/i });
    expect(table.closest('article')).toHaveTextContent(/closed · 1 trial/);
    expect([...table.querySelectorAll('thead th')].map((th) => th.textContent).slice(1, 3)).toEqual(['Figure', 'Genes']);
  });

  it('pages through a marker table by cluster', async () => {
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [{ ...run, id: 'run_m1', release: { key: 'seurat-markers' }, choices: {} }] }));
    window.electronAPI.agentRunTable = vi.fn(async (p, r, { group }) => ({
      type: 'deg_markers', groups: ['0', '1'], columns: ['gene', 'cluster', 'avg_log2FC'],
      rows: group === '1' ? [['Cd3e', '1', '2.5']] : [['Ptf1a', '0', '4.25'], ['Cd3e', '1', '2.5']], totalRows: group === '1' ? 1 : 2, hasMore: false,
    }));
    render(<AgentWorkflows projectId="proj_1" role="viewer" />);
    fireEvent.click(await screen.findByRole('button', { name: 'View markers' }));
    expect(await screen.findByText('Ptf1a')).toBeInTheDocument();
    expect(screen.getByText('4.250')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cluster'), { target: { value: '1' } });
    await waitFor(() => expect(screen.queryByText('Ptf1a')).not.toBeInTheDocument());
    expect(window.electronAPI.agentRunTable).toHaveBeenLastCalledWith('proj_1', 'run_m1', expect.objectContaining({ group: '1', offset: 0 }));
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'p_val_adj:asc' } });
    await waitFor(() => expect(window.electronAPI.agentRunTable).toHaveBeenLastCalledWith('proj_1', 'run_m1', expect.objectContaining({ sort: 'p_val_adj:asc' })));
  });

  it('offers to re-approve releases a server update changed', async () => {
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: true, releases: [
      { ...release, previousApproval: { version: '0.9', digest: 'c'.repeat(64) } },
      { ...release, id: 'rel_2', key: 'standard-figures', title: 'Figures', previousApproval: { version: '1' } },
    ] }));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    expect(await screen.findByText(/2 releases this project approved changed in a server update/)).toBeInTheDocument();
    expect(screen.getByText('Updated since you approved v0.9')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Re-approve all 2' }));
    await waitFor(() => expect(window.electronAPI.approveWorkflowRelease).toHaveBeenCalledTimes(2));
    expect(window.electronAPI.approveWorkflowRelease).toHaveBeenCalledWith('proj_1', 'rel_2', release.digest);
  });

  it('says how long a run has been going and why a run failed', async () => {
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [
      { ...run, id: 'run_2', trialNumber: 2, state: 'running', startedAt: new Date(Date.now() - 7 * 60000).toISOString() },
      { ...run, id: 'run_3', trialNumber: 3, state: 'failed', failure: { code: 'R_PACKAGE_UNAVAILABLE', message: 'A package this analysis needs is not installed.' } },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="viewer" />);
    expect(await screen.findByText('for 7 min')).toBeInTheDocument();
    expect(screen.getByText('A package this analysis needs is not installed.')).toBeInTheDocument();
  });

  it('lets the sponsor fix a gene panel or leave the genes to the agent', async () => {
    const figures = { ...release, id: 'rel_f', key: 'standard-figures', title: 'Figures', jobType: 'explore.summarize.v1',
      inputs: [{ name: 'clustering', kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'] }],
      parameterSchema: { recipe: { type: 'enum', values: ['figure_umap', 'figure_dot'], default: 'figure_umap' }, featureNames: { type: 'geneList' } },
      approval: { id: 'wfa_f' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }, figures] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [
      { id: 'study_1', name: 'Sweep', releaseId: 'rel_1', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: 'run_1' },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'Figures' } });
    fireEvent.change(screen.getByLabelText('Approved release'), { target: { value: 'rel_f' } });
    fireEvent.change(screen.getByLabelText(/^Builds on/), { target: { value: 'study_1' } });
    // Gene lists are not offered as a comma-separated variation.
    expect([...screen.getByLabelText(/Parameter the agent may vary/).options].map((o) => o.textContent)).not.toContain('Genes');
    const genes = screen.getByLabelText(/Genes in dot plot/);
    fireEvent.change(genes, { target: { value: 'fixed' } });
    fireEvent.change(screen.getByLabelText(/Gene symbols/), { target: { value: 'CD3E, MS4A1 CD14' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({
      fixedParameters: { featureNames: 'CD3E,MS4A1,CD14' } })));

    fireEvent.change(screen.getByLabelText('Study name'), { target: { value: 'Figures 2' } });
    fireEvent.change(screen.getByLabelText(/^Builds on/), { target: { value: 'study_1' } });
    fireEvent.change(screen.getByLabelText(/Genes in dot plot/), { target: { value: 'agent' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenLastCalledWith('proj_1', expect.objectContaining({
      variations: { featureNames: ['*'] } })));
  });

  it('still offers an accepted study whose release was later superseded', async () => {
    const markers = { ...release, id: 'rel_2', key: 'seurat-markers', title: 'Markers', jobType: 'deg.find_markers.v1',
      inputs: [{ name: 'clustering', kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'] }],
      parameterSchema: {}, approval: { id: 'wfa_2' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [markers] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [
      { id: 'study_old', name: 'Old sweep', releaseId: 'rel_superseded', releaseKey: 'seurat-qc-cluster', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: 'run_1' },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    const source = await screen.findByLabelText(/^Builds on/);
    expect([...source.options].map((o) => o.textContent)).toContain('Old sweep');
  });

  it('offers only declared non-inferential metrics as selection rules', async () => {
    const de = { ...release, id: 'rel_de', key: 'condition-pseudobulk', title: 'Condition DE', jobType: 'condition.pseudobulk_de.v1',
      selectableMetrics: [
        { key: 'testedGeneCount', label: 'genes tested', kind: 'descriptive' },
        { key: 'significantResultCount', label: 'significant results', kind: 'inferential' },
      ], approval: { id: 'wfa_de' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [de] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    const metric = await screen.findByLabelText('Selection metric');
    const options = [...metric.options].map((o) => o.value);
    expect(options).toContain('testedGeneCount');
    expect(options).not.toContain('significantResultCount');
  });

  it('lets a person build a study on their own saved pipeline result', async () => {
    const markers = { ...release, id: 'rel_2', key: 'seurat-markers', title: 'Markers', jobType: 'deg.find_markers.v1',
      inputs: [{ name: 'clustering', kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'], requiresStage: 'cluster' }],
      parameterSchema: {}, approval: { id: 'wfa_2' } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }, markers] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [], ownResults: [
      { analysisObjectId: 'ao_own', name: 'Seurat pipeline result', datasetName: 'C144.h5', jobType: 'seurat.pipeline.v1', stopAfter: 'umap' },
      { analysisObjectId: 'ao_pca', name: 'Stopped at PCA', jobType: 'seurat.pipeline.v1', stopAfter: 'pca' },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'Markers' } });
    fireEvent.change(screen.getByLabelText('Approved release'), { target: { value: 'rel_2' } });
    const source = screen.getByLabelText(/^Builds on/);
    expect([...source.options].map((o) => o.textContent)).toEqual(['Choose a result…', 'Seurat pipeline result · C144.h5']);
    fireEvent.change(source, { target: { value: 'ao_own' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({ sourceAnalysisObjectId: 'ao_own' })));
    expect(window.electronAPI.createStudy.mock.calls[0][1].sourceStudyId).toBeUndefined();
  });

  it('searches releases and keeps the exact digest out of sight until asked', async () => {
    const other = { ...release, id: 'rel_3', key: 'pathway-gsea', title: 'Pathway enrichment', jobType: 'enrichment.gsea.v1', digest: 'c'.repeat(64) };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: true, releases: [release, other] }));
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    expect(await screen.findByText('Pathway enrichment')).toBeInTheDocument();
    // The digest sits behind the fingerprint control, not in the card text.
    const exact = screen.getByRole('button', { name: 'Exact release of Seurat QC' });
    expect(exact).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(exact);
    expect(exact).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('a'.repeat(64))).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search releases' }), { target: { value: 'pathway' } });
    expect(screen.queryByText('Seurat QC')).not.toBeInTheDocument();
    expect(screen.getByText('Pathway enrichment')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search releases' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approved' }));
    expect(screen.getByText('No release matches.')).toBeInTheDocument();
  });

  it('opens a candidate result in the workspace', async () => {
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [{ ...run, resultAnalysisObjectId: 'ao_1' }] }));
    const onOpenResult = vi.fn();
    render(<AgentWorkflows projectId="proj_1" role="viewer" onOpenResult={onOpenResult} />);
    fireEvent.click(await screen.findByRole('button', { name: /open in workspace/i }));
    expect(onOpenResult).toHaveBeenCalledWith('ao_1', undefined);
  });

  it('opens a clustering trial on its UMAP and a QC-only trial on Quality control', async () => {
    const { resultView } = await import('./AgentWorkflows');
    expect(resultView({ release: { key: 'seurat-qc-cluster' }, summary: { completedStage: 'umap' } })).toBe('umap');
    expect(resultView({ release: { key: 'seurat-qc-cluster' }, choices: { stopAfter: 'qc' } })).toBe('qc');
    expect(resultView({ release: { key: 'seurat-markers' } })).toBeUndefined();
  });

  it('marks the trial the study rule recommends and sends a chosen rule', async () => {
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [{ id: 'study_1', name: 'Sweep', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800, acceptedRunId: null, selectionRule: { metric: 'nClusters', goal: 'max' } }] }));
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [
      { ...run, summary: { nClusters: 7 } },
      { ...run, id: 'run_2', trialNumber: 2, summary: { nClusters: 11 } },
      { ...run, id: 'run_3', trialNumber: 3, state: 'failed', summary: { nClusters: 99 } },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="viewer" />);
    const table = await screen.findByRole('table', { name: /trials for sweep/i });
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows[1].textContent).toContain('Best by rule');
    expect(rows[0].textContent + rows[2].textContent).not.toContain('Best by rule');
    expect(screen.getByText(/rule: most clusters/)).toBeInTheDocument();
  });

  it('creates a study with typed allowed values and hides approval from non-managers', async () => {
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'Sweep 2' } });
    fireEvent.click(await screen.findByLabelText('pbmc.h5'));
    fireEvent.change(screen.getByLabelText('Parameter the agent may vary'), { target: { value: 'clusterResolution' } });
    fireEvent.change(screen.getByLabelText(/Allowed values/), { target: { value: '0.5, 1.2' } });
    fireEvent.change(screen.getByLabelText('Selection metric'), { target: { value: 'nClusters' } });
    fireEvent.change(screen.getByLabelText('Selection goal'), { target: { value: 'min' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', {
      name: 'Sweep 2', releaseId: 'rel_1', datasetIds: ['ds_1'], maxTrials: 4, variations: { clusterResolution: [0.5, 1.2] }, selectionRule: { metric: 'nClusters', goal: 'min' },
    }));
    expect(screen.queryByRole('button', { name: /^revoke$/i })).not.toBeInTheDocument();
  });

  it('fixes chosen settings for every trial and leaves the rest at release defaults', async () => {
    const qc = { ...release, approval: { id: 'wfa_1' }, parameterSchema: { ...release.parameterSchema,
      maxPercentMt: { type: 'number', min: 0, max: 100, default: 5 } } };
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [qc] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'v3 QC' } });
    fireEvent.click(await screen.findByLabelText('pbmc.h5'));
    expect(screen.getByRole('option', { name: 'Resolution' })).toHaveValue('clusterResolution');
    fireEvent.change(screen.getByLabelText('Parameter the agent may vary'), { target: { value: 'clusterResolution' } });
    fireEvent.change(screen.getByLabelText(/Allowed values/), { target: { value: '0.4, 0.8' } });
    // The varied parameter is not offered as a fixed setting.
    expect(screen.queryByRole('spinbutton', { name: 'Resolution' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Max mitochondrial RNA (%)'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({
      variations: { clusterResolution: [0.4, 0.8] }, fixedParameters: { maxPercentMt: 20 },
    })));
  });

  it('reloads runs when the page refreshes and while a run is still going', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [{ ...run, state: 'running' }] }));
      const { rerender } = render(<AgentWorkflows projectId="proj_1" role="owner" refreshToken={0} />);
      await screen.findByText('running');
      const calls = window.electronAPI.listAgentRuns.mock.calls.length;
      rerender(<AgentWorkflows projectId="proj_1" role="owner" refreshToken={1} />);
      await waitFor(() => expect(window.electronAPI.listAgentRuns.mock.calls.length).toBeGreaterThan(calls));
      window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [run] }));
      await vi.advanceTimersByTimeAsync(10000);
      expect(await screen.findByText(/candidate ready/i)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the notes the study agent wrote after its trials began', async () => {
    const agent = { principalId: 'agt_1', displayName: 'Runner' };
    window.electronAPI.listAgentRuns = vi.fn(async () => ({ runs: [{ ...run, agent, createdAt: '2026-01-02T00:00:00Z' }] }));
    window.electronAPI.getAgentNotebook = vi.fn(async () => ({ cells: [
      { kind: 'note', id: 'n_old', agent, createdAt: '2026-01-01T00:00:00Z', tab: 'cluster', markdown: 'Before the study.' },
      { kind: 'note', id: 'n_1', agent, createdAt: '2026-01-02T01:00:00Z', tab: 'cluster', tabLabel: 'Cluster', markdown: '**Recommend trial 2.**\n\n| Trial | Clusters |\n|---|---|\n| 2 | 11 |' },
      { kind: 'note', id: 'n_other', agent: { principalId: 'agt_2' }, createdAt: '2026-01-02T02:00:00Z', tab: 'cluster', markdown: 'Another agent.' },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    const summary = await screen.findByText('Agent notes on these trials (1)');
    fireEvent.click(summary);
    expect(screen.getByText('Recommend trial 2.')).toBeInTheDocument();
    expect(screen.queryByText('Before the study.')).not.toBeInTheDocument();
    expect(screen.queryByText('Another agent.')).not.toBeInTheDocument();
  });

  it('recreates a stale study on the current release with the same settings and closes the old one', async () => {
    window.electronAPI.closeStudy = vi.fn(async () => ({}));
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: true, releases: [{ ...release, approval: { id: 'wfa_1' } }] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [{
      id: 'study_old', name: 'Sweep', releaseId: 'rel_old', releaseKey: 'seurat-qc-cluster', runnable: false, status: 'open',
      inputs: [{ datasetId: 'ds_1', analysisObjectId: 'ao_in' }], variations: { clusterResolution: [0.4, 0.8] },
      fixedParameters: { maxPercentMt: 20 }, maxTrials: 3, maxCpuSeconds: 10800,
    }] }));
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Recreate on current release' }));
    await waitFor(() => expect(window.electronAPI.closeStudy).toHaveBeenCalledWith('proj_1', 'study_old'));
    expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', {
      name: 'Sweep', releaseId: 'rel_1', maxTrials: 3, datasetIds: ['ds_1'],
      variations: { clusterResolution: [0.4, 0.8] }, fixedParameters: { maxPercentMt: 20 },
    });
  });

  it('says inside the stale study why recreating it was refused, and keeps it open', async () => {
    window.electronAPI.closeStudy = vi.fn(async () => ({}));
    window.electronAPI.createStudy = vi.fn(async () => {
      throw Object.assign(new Error("recipe 'study_composition' can never run with the fixed settings: contrastId applies only to study_de and study_pathways."), { code: 'INVALID_INPUT' });
    });
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: true, releases: [{ ...release, approval: { id: 'wfa_1' } }] }));
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [{
      id: 'study_old', name: 'Figures', releaseId: 'rel_old', releaseKey: 'seurat-qc-cluster', runnable: false, status: 'open',
      inputs: [{ datasetId: 'ds_1' }], variations: {}, fixedParameters: {}, maxTrials: 3, maxCpuSeconds: 10800,
    }] }));
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Recreate on current release' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('can never run with the fixed settings');
    expect(alert.closest('article')).toHaveTextContent('Figures');
    expect(window.electronAPI.closeStudy).not.toHaveBeenCalled();
  });

  it('warns that an open study cannot run once its release is no longer approved', async () => {
    window.electronAPI.listStudies = vi.fn(async () => ({ studies: [
      { id: 'study_old', name: 'Old sweep', releaseId: 'rel_superseded', status: 'open', variations: {}, maxTrials: 3, maxCpuSeconds: 10800 },
    ] }));
    render(<AgentWorkflows projectId="proj_1" role="owner" />);
    expect(await screen.findByText(/no longer approved/i)).toBeInTheDocument();
  });

  it('offers the Slurm target only when the cluster is available and sends it with the study', async () => {
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }] }));
    window.electronAPI.listComputeTargets = vi.fn(async () => ({ targets: [{ name: 'local', available: true }, { name: 'slurm', available: true, partition: 'normal' }] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    fireEvent.change(await screen.findByLabelText('Study name'), { target: { value: 'HPC sweep' } });
    fireEvent.click(await screen.findByLabelText('pbmc.h5'));
    fireEvent.change(await screen.findByLabelText('Runs on'), { target: { value: 'slurm' } });
    fireEvent.click(screen.getByRole('button', { name: /create study/i }));
    await waitFor(() => expect(window.electronAPI.createStudy).toHaveBeenCalledWith('proj_1', expect.objectContaining({ executionTarget: 'slurm' })));
  });

  it('hides the target choice when no cluster is available', async () => {
    window.electronAPI.listWorkflowReleases = vi.fn(async () => ({ canApprove: false, releases: [{ ...release, approval: { id: 'wfa_1' } }] }));
    window.electronAPI.listComputeTargets = vi.fn(async () => ({ targets: [{ name: 'local', available: true }, { name: 'slurm', available: false }] }));
    render(<AgentWorkflows projectId="proj_1" role="analyst" />);
    await screen.findByLabelText('Study name');
    await waitFor(() => expect(window.electronAPI.listComputeTargets).toHaveBeenCalled());
    expect(screen.queryByLabelText('Runs on')).not.toBeInTheDocument();
  });
});

describe('runningFor', () => {
  it('reads as minutes or hours', () => {
    const now = Date.parse('2030-01-01T02:00:00Z');
    expect(runningFor('2030-01-01T01:59:30Z', now)).toBe('under a minute');
    expect(runningFor('2030-01-01T01:48:00Z', now)).toBe('12 min');
    expect(runningFor('2030-01-01T00:35:00Z', now)).toBe('1 h 25 min');
    expect(runningFor(null, now)).toBe('');
  });
});
