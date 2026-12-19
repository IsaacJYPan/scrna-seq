import { copySavedVersionToComputer, copySavedVersionToServer } from './savedVersionCopy';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import ExecutionTargetIndicator from './components/ExecutionTargetIndicator';
import LiveUnavailable from './components/LiveUnavailable';
import useComputeRunner from './runtime/useComputeRunner';
import AnalysisStatusBar from './components/AnalysisStatusBar';
import { SubmissionRecoveryNotice } from './components/SubmissionRecovery';
import { clearSubmissionRecovery } from './executions/submissionRecovery';
import { Loader2, Microscope } from 'lucide-react';
import Sidebar from './components/Sidebar';
import Login from './pages/Login';
import ProvenanceDrawer from './components/ProvenanceDrawer';
import { useProjectPipelineSelection } from './pipelines/useProjectPipelineSelection';
import { mergeWorkflowUpdate } from './pipelines/workflowApi';
import {
  consumeSavedObjectSelection,
  hasAttachedLiveRObject,
  PIPELINE_PROBE_MAX_RETRIES,
  pipelineProbeAction,
  pipelineProbeRetryDelay,
  recordedQcThresholds,
  serverUnsavedLiveChanges,
} from './liveRState';
import { saveAndOpenCurrentAnalysis } from './liveCheckpointSave';
import { publicErrorMessage, responseError } from './publicError';
import { setLiveReloadWaiter } from './api';
import { getExecutionTargetSnapshot } from './runtime/executionTarget';
import { originalHistoryScopeChanged, prepareOriginalObjectHistory } from './analyses/openOriginalHistory';
import { openWorkflowSnapshot } from './analyses/researchAnalysisApi';
import { validateWorkflowRestoration } from './analyses/workflowSnapshotClient';
import { buildProjectProvenancePayload } from './projectProvenance';
import { FigureProjectProvider, FIGURE_WRITE_ROLES } from './figures/FigureProjectContext';
import { carryTabParams } from './hooks/useTabParams';
import { useDeploymentPolicy } from './hooks/useDeploymentPolicy';
import { useTheme } from './hooks/useTheme';
import { useComputeStatus } from './hooks/useComputeStatus';
import { useFigureGallerySummary } from './hooks/useFigureGallerySummary';
import { useSessionAuth } from './hooks/useSessionAuth';

import {
  saveProvenance,
  loadPersistedProvenance,
  getProvenanceChain,
  makeCacheKey,
  getCachedResult,
  setCachedResult,
} from './provenance';
import {
  buildAnalysisObjectSummary,
  cacheSelectedAnalysisObject,
  cacheSelectedProject,
  createAnalysisObjectForLiveLoad,
  createEmptyWorkspace,
  createProjectWithBackend,
  loadBackendProjectState,
  loadProjectAnalysisObjectState,
  mapBackendAnalysisObject,
  markObjectAttached,
  persistAnalysisObjectSummary,
  reconcileAnalysisObjectMetadata,
} from './backendWorkspaceModel';
import { APP_NAME } from './brand';
import { onProjectJobSettled } from './projectJobEvents';
import { isStaleChunkError, reloadForNewBuild } from './staleChunkReload';

const Workspace = React.lazy(() => import('./pages/Workspace'));
const ResearchAnalyses = React.lazy(() => import('./pages/ResearchAnalyses'));
const QualityControl = React.lazy(() => import('./pages/QualityControl'));
const Normalization = React.lazy(() => import('./pages/Normalization'));
const PCA = React.lazy(() => import('./pages/PCA'));
const Clustering = React.lazy(() => import('./pages/Clustering'));
const UMAPView = React.lazy(() => import('./pages/UMAPView'));
const FeaturePlot = React.lazy(() => import('./pages/FeaturePlot'));
const TissueMap = React.lazy(() => import('./pages/TissueMap'));
const HeatmapPlot = React.lazy(() => import('./pages/HeatmapPlot'));
const DotPlot = React.lazy(() => import('./pages/DotPlot'));
const GeneViewer = React.lazy(() => import('./pages/GeneViewer'));
const AUTOSAVE_DELAY_MS = 2000;
// How long a run started during a save waits for the save to finish.
const CHECKPOINT_SAVE_WAIT_MS = 5 * 60 * 1000;
const HISTORY_PERSISTENCE_NOTICE = 'The analysis completed, but some history or cached result details could not be saved. Keep the current result and check Runs & Results. Do not rerun it just to repair history.';
const DifferentialExpression = React.lazy(() => import('./pages/DifferentialExpression'));
const PathwayEnrichment = React.lazy(() => import('./pages/PathwayEnrichment'));
const CellChat = React.lazy(() => import('./pages/CellChat'));
const Publication = React.lazy(() => import('./pages/Publication'));
const Validation = React.lazy(() => import('./pages/Validation'));
const LineageExplorer = React.lazy(() => import('./pages/LineageExplorer'));
const ProjectHistory = React.lazy(() => import('./pages/ProjectHistory'));
const BatchIntegration = React.lazy(() => import('./pages/BatchIntegration'));
const Collaborators = React.lazy(() => import('./pages/Collaborators'));
const AgentAccess = React.lazy(() => import('./pages/AgentAccess'));
const AgentNotebookPage = React.lazy(() => import('./pages/AgentNotebookPage'));
const AgentWorkDock = React.lazy(() => import('./components/AgentNotebook').then((m) => ({ default: m.AgentWorkDock })));
const Inspect = React.lazy(() => import('./pages/Inspect'));
const Diagnostics = React.lazy(() => import('./pages/Diagnostics'));
const PipelineManager = React.lazy(() => import('./pages/PipelineManager'));
const WorkflowWorkbench = React.lazy(() => import('./components/WorkflowWorkbench'));
const ExploratoryAnalysis = React.lazy(() => import('./pages/ExploratoryAnalysis'));
const AnalysisBranches = React.lazy(() => import('./pages/AnalysisBranches'));
const StudyDesign = React.lazy(() => import('./pages/StudyDesign'));
const ExpertR = React.lazy(() => import('./pages/ExpertR'));
const AccountSecurity = React.lazy(() => import('./pages/AccountSecurity'));
const ComputeRunners = React.lazy(() => import('./pages/ComputeRunners'));

// Pipeline step ordering — used for downstream invalidation
// Order of dependence: Harmony corrects PCA, then Cluster and UMAP use it.
const PIPELINE_ORDER = ['qc', 'normalize', 'pca', 'integrate', 'cluster', 'umap'];

// Human-readable name per tab, used for a visually-hidden <h1> so every
// authenticated view has a level-1 heading (pages render their own <h2>). This
// keeps the screen-reader heading tree rooted instead of starting at h2.
const TAB_TITLES = {
  account: 'Account security',
  analyses: 'Analyses',
  workspace: 'Workbench', 'pipeline-manager': 'Pipelines', team: 'Collaborators', agents: 'Agent access',
  'agent-notebook': 'Agent activity',
  branches: 'Analysis Branches',
  'study-design': 'Study Design',
  'expert-r': 'R console',
  inspect: 'Inspect', lineage: 'Lineage', qc: 'Quality control', normalize: 'Normalize',
  integrate: 'Integration', pca: 'PCA', cluster: 'Cluster',
  umap: 'UMAP', featureplot: 'Feature Plot', tissue: 'Tissue Map', heatmap: 'Heatmap',
  dotplot: 'Dot Plot', geneviewer: 'Gene Expression', deg: 'Differential Expression',
  explore: 'Exploratory Analysis',
  history: 'Runs & Results', enrichment: 'Pathway enrichment',
  cellchat: 'Cell communication', publication: 'Figure gallery',
  validation: 'Validation', diagnostics: 'Technical support',
};

// Error boundary to prevent full-app crashes from individual page errors
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }
  componentDidCatch(error, info) {
    if (isStaleChunkError(error) && reloadForNewBuild()) return;
    console.error('[ErrorBoundary]', error, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full bg-background p-6 lg:p-8">
          <div role="alert" className="max-w-xl border-l-2 border-danger pl-4">
            <h2 className="text-lg font-semibold text-text">This page stopped working</h2>
            <p className="mt-1 text-sm text-textMuted">Your saved work is not affected. Try loading the page again.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => this.setState({ hasError: false, error: null })} className="btn btn-primary">Try again</button>
              {this.props.onReturn && <button type="button" onClick={() => { this.setState({ hasError: false, error: null }); this.props.onReturn(); }} className="btn btn-secondary">Back to workspace</button>}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Lazy-mount tab content. A tab's subtree is not mounted until the tab is first
// activated; after that it stays mounted (just visually hidden) so per-tab state
// survives navigation. Deferring the initial mount is important: every analysis
// tab fires its own live-R probes on mount (e.g. /genes, /meta-values), and the
// R proxy admits only one in-flight analytical request per user — mounting all
// tabs at once produced a burst of "R service is busy" (429) responses on load.
// Saving opens the saved version under a new object id, which remounts each
// page. Remember where the pages were scrolled so the save does not send the
// researcher back to the top.
const SCROLLER_SELECTOR = '.page-scroll, .overflow-auto, .overflow-y-auto';
const pendingTabScroll = new Map();
export function rememberTabScroll() {
  pendingTabScroll.clear();
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-tab-content]').forEach(container => {
    const offsets = [...container.querySelectorAll(SCROLLER_SELECTOR)].map(el => el.scrollTop);
    if (offsets.some(top => top > 0)) pendingTabScroll.set(container.getAttribute('data-tab-content'), offsets);
  });
}

function useRestoredScroll(id, contextKey, ref) {
  useEffect(() => {
    const offsets = pendingTabScroll.get(id);
    if (!offsets || !ref.current) return undefined;
    pendingTabScroll.delete(id);
    let frame = 0;
    let stopped = false;
    const started = Date.now();
    const stop = () => { stopped = true; };
    const container = ref.current;
    container.addEventListener('wheel', stop, { passive: true, once: true });
    container.addEventListener('touchstart', stop, { passive: true, once: true });
    container.addEventListener('keydown', stop, { once: true });
    // Content arrives asynchronously; keep applying the offset until the page
    // is tall enough to hold it, or for three seconds.
    const step = () => {
      if (stopped || !ref.current) return;
      const scrollers = [...ref.current.querySelectorAll(SCROLLER_SELECTOR)];
      let done = scrollers.length >= offsets.length;
      offsets.forEach((top, index) => {
        const el = scrollers[index];
        if (!el || top <= 0) return;
        if (Math.abs(el.scrollTop - top) > 1) { el.scrollTop = top; if (Math.abs(el.scrollTop - top) > 1) done = false; }
      });
      if (!done && Date.now() - started < 3000) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(frame);
      container.removeEventListener('wheel', stop);
      container.removeEventListener('touchstart', stop);
      container.removeEventListener('keydown', stop);
    };
  }, [id, contextKey, ref]);
}

export const TabContent = ({ id, activeTab, contextKey = 'workspace', children }) => {
  const [visitedContext, setVisitedContext] = useState(activeTab === id ? contextKey : null);
  const containerRef = useRef(null);
  useEffect(() => {
    if (activeTab === id) setVisitedContext(contextKey);
  }, [activeTab, id, contextKey]);
  useRestoredScroll(id, contextKey, containerRef);
  return (
    <div ref={containerRef} data-tab-content={id} className={`absolute inset-0 ${activeTab === id ? 'block' : 'hidden'}`}>
      {visitedContext === contextKey || activeTab === id ? (
        <React.Suspense fallback={(
          <div role="status" className="flex h-full items-center justify-center text-sm text-textMuted">
            Opening {TAB_TITLES[id] || 'workspace'}…
          </div>
        )}>
          {children}
        </React.Suspense>
      ) : null}
    </div>
  );
};

// Reopens a saved analysis version in the person's R session after the
// server lost it (a restart). Resolves { ok } once the load job settles.
async function reopenSavedVersion(api, projectId, objectId, { intervalMs = 2500, maxPolls = 120 } = {}) {
  try {
    let job = await api.createProjectJob(projectId, { jobType: 'checkpoint.load.v1', analysisObjectId: objectId, parameters: {} });
    for (let i = 0; i < maxPolls && ['queued', 'running'].includes(job?.status); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      job = await api.getProjectJob(projectId, job.id);
    }
    return { ok: job?.status === 'completed' };
  } catch (error) {
    // A saved version kept on another computer says which one.
    const elsewhere = error?.code === 'DATA_ON_OTHER_COMPUTER';
    return {
      ok: false,
      message: elsewhere ? publicErrorMessage(error, '') : '',
      onOtherComputer: elsewhere,
      canCopyToServer: elsewhere && error?.canCopyToServer === true,
      copyToComputer: elsewhere && error?.copyToComputer ? error.copyToComputer : null,
    };
  }
}

export default function App() {
  // A runner's pairing link (/?pair=CODE) opens the Compute page.
  const [activeTab, setActiveTab] = useState(() => (
    typeof window !== 'undefined' && /[?&]pair=/.test(window.location.search) ? 'compute' : 'workspace'
  ));
  // Choosing the page you are already on returns it to its main view.
  const [labelRequest, setLabelRequest] = useState(null);
  const [sidebarReselect, setSidebarReselect] = useState({});
  const selectFromSidebar = useCallback(id => {
    if (id === activeTab) {
      setSidebarReselect(previous => ({ ...previous, [id]: (previous[id] || 0) + 1 }));
      // ...and back to its top, wherever the page scrolls.
      requestAnimationFrame(() => {
        const root = document.querySelector(`[data-tab-content="${id}"]`);
        if (!root) return;
        [root, ...root.querySelectorAll('*')].forEach(element => { if (element.scrollTop > 0) element.scrollTop = 0; });
      });
    }
    setActiveTab(id);
  }, [activeTab]);
  const returnToWorkspace = useCallback(() => setActiveTab('workspace'), []);
  // Other pages ask Projects to open its Add dataset dialog by bumping this.
  const [importRequest, setImportRequest] = useState(0);
  const [addDatasetRequest, setAddDatasetRequest] = useState(0);
  const requestAddDataset = useCallback(() => { setAddDatasetRequest((count) => count + 1); setActiveTab('workspace'); }, []);
  const [activeWorkflow, setActiveWorkflow] = useState(null);
  const workflowNavigation = React.useRef(null);
  const [savedWorkflowNotice, setSavedWorkflowNotice] = useState('');
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [theme, setTheme] = useTheme();

  // Pipeline state tracking

  const [pipelineState, setPipelineState] = useState({
    qc: false,
    normalize: false,
    integrate: false,
    pca: false,
    cluster: false,
    annotate: false,
    umap: false,
    clusterCount: 0,
    clusterDims: 15  // default dims; updated when clustering runs
  });
  const [unsavedLiveChanges, setUnsavedLiveChanges] = useState(false);
  // Live R calls in flight, and a tick after each one ends; autosave waits
  // for a quiet moment after the last change.
  const liveCallsRef = React.useRef(0);
  const [liveActivity, setLiveActivity] = useState(0);
  const [liveRecoveryNotice, setLiveRecoveryNotice] = useState('');
  const [liveRecoveryOnOtherComputer, setLiveRecoveryOnOtherComputer] = useState(false);
  // { objectId, projectId } of a saved version the person may copy to the server.
  const [liveRecoveryCopy, setLiveRecoveryCopy] = useState(null);
  // When the analysis server restarts, the selected saved version is reopened
  // once automatically instead of leaving the person at a "not loaded" gate.
  const [liveReopening, setLiveReopening] = useState(false);
  const liveReopenTriedRef = React.useRef(new Set());
  // Bumped when R answers that it holds no object although this page thinks
  // one is open (the R process or the computer running it restarted).
  const [liveObjectLost, setLiveObjectLost] = useState(0);
  // Requests that found R without the open analysis wait here while the saved
  // version is reloaded, then run once more; the page never sees the failure.
  const liveReloadWaitRef = useRef(null);
  const finishLiveReload = useCallback((ok) => {
    const wait = liveReloadWaitRef.current;
    if (!wait) return;
    clearTimeout(wait.timer);
    liveReloadWaitRef.current = null;
    wait.resolve(ok);
  }, []);
  const awaitLiveReload = useCallback(() => {
    if (!liveReloadWaitRef.current) {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      const timer = setTimeout(() => finishLiveReload(false), 120000);
      liveReloadWaitRef.current = { promise, resolve, timer };
      setLiveObjectLost(value => value + 1);
    }
    return liveReloadWaitRef.current.promise;
  }, [finishLiveReload]);
  useEffect(() => {
    setLiveReloadWaiter(awaitLiveReload);
    return () => setLiveReloadWaiter(null);
  }, [awaitLiveReload]);
  const [historyPersistenceNotice, setHistoryPersistenceNotice] = useState('');
  const [checkpointSaveState, setCheckpointSaveState] = useState({ phase: 'idle', message: '', durableSaved: false });
  const checkpointSaveRequestRef = React.useRef(0);
  const checkpointSaveOpenedObjectRef = React.useRef(null);
  const checkpointSaveBusy = ['saving', 'opening', 'pending'].includes(checkpointSaveState.phase);
  // Gate that blocks per-page cache hydration until after the R session
  // identity and selected-object attachment probes complete. Without this
  // gate the pages fire onlyIfCached calls with the wrong (new) session ID
  // and miss the saved result cache.
  const [sessionCheckDone, setSessionCheckDone] = useState(false);

  const {
    user, setUser, authResolution, setAuthResolution, retryAuth, loggedOutNotice, setLoggedOutNotice,
  } = useSessionAuth();
  const isLoggedIn = !!user;

  const deploymentPolicy = useDeploymentPolicy(user?.id);

  const [figureRefreshToken, setFigureRefreshToken] = useState(0);
  const [figureProjectId, setFigureProjectId] = useState(null);

  // Refresh the gallery badge on login, when entering/leaving the Figure
  // Gallery, and after a save, rather than on every unrelated tab navigation.
  const onPublicationTab = activeTab === 'publication';
  const { figuresCount, figureCollections } = useFigureGallerySummary({
    userEmail: user?.email,
    projectId: figureProjectId,
    refreshKey: `${onPublicationTab}:${figureRefreshToken}`,
  });

  // Local workspace shell. Backend projects/analysis objects are loaded after
  // login; localStorage is no longer a durable project/object source.
  const [workspaces, setWorkspaces] = useState(() => [
    createEmptyWorkspace({ collaborators: ['me@lab.edu'] }),
  ]);
  const [activeWsIndex, setActiveWsIndex] = useState(0);
  const [backendModelStatus, setBackendModelStatus] = useState({
    projectsLoading: false,
    objectsLoading: false,
    error: null,
    projectCacheCleared: false,
    objectCacheCleared: false,
  });

  const currentWs = workspaces[activeWsIndex];
  const selectedObjects = currentWs.objects.filter(obj => currentWs.selectedObjectIds?.includes(obj.id));
  const datasetInfo = selectedObjects.length > 0 ? selectedObjects[0] : (currentWs.objects[0] || null);
  const activeProjectIdForPipeline = currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  const workflowContext = React.useMemo(() => ({ active: true, userId: user?.id, projectId: activeProjectIdForPipeline, analysisObjectId: datasetInfo?.id }), [user?.id, activeProjectIdForPipeline, datasetInfo?.id]);
  useEffect(() => { setHistoryPersistenceNotice(''); }, [user?.id, datasetInfo?.id]);
  useEffect(() => {
    workflowContext.active = true;
    return () => { workflowContext.active = false; };
  }, [workflowContext]);
  const updateWorkflow = useCallback((instance, { replace = false } = {}) => {
    if (!workflowContext.active || instance.projectId !== workflowContext.projectId || instance.analysisObjectId !== workflowContext.analysisObjectId) return;
    setActiveWorkflow(current => mergeWorkflowUpdate(current, instance, replace));
    if (replace) setActiveTab(current => current.startsWith('workflow:') && !instance.package.tabs.some(tab => current === `workflow:${tab.id}`) ? `workflow:${instance.package.tabs[0].id}` : current);
  }, [workflowContext]);
  useEffect(() => {
    const incoming = workflowNavigation.current;
    workflowNavigation.current = null;
    if (incoming && incoming.userId === user?.id && incoming.projectId === activeProjectIdForPipeline && incoming.objectId === datasetInfo?.id) return;
    setActiveWorkflow(null);
    setSavedWorkflowNotice('');
    setActiveTab(current => current.startsWith('workflow:') ? 'pipeline-manager' : current);
  }, [user?.id, activeProjectIdForPipeline, datasetInfo?.id]);
  const currentProvId = currentWs.branches[currentWs.activeBranch];
  const { activePipeline, handlePipelineSelectionChanged } = useProjectPipelineSelection({
    api: window.electronAPI,
    projectId: activeProjectIdForPipeline,
    userEmail: user?.email,
  });

  const [apiStatus, setApiStatus] = useState('Checking backend');
  const computeStatus = useComputeStatus(user?.email);
  const [provenanceRecords, setProvenanceRecords] = useState([]);
  const [drawerProvId, setDrawerProvId] = useState(null);
  // Session provenance id -> project provenance id, so the project history
  // keeps each step's parent links (used to export only what figures need).
  const projectProvenanceIds = React.useRef(new Map());
  const [drawerChain, setDrawerChain] = useState(null);
  // R process session ID — changes on every restart, busting the pipeline cache
  // so that all stateful steps re-execute in R and rebuild global_obj.
  const [rSessionId, setRSessionId] = useState(null);
  const sessionReady = sessionCheckDone && !!rSessionId;

  useEffect(() => {
    if (!user?.email) return;

    loadPersistedProvenance()
      .then(records => {
        if (records && records.length > 0) {
          setProvenanceRecords(records);
        }
      })
      .catch(err => {
        console.warn('[App] Failed to load persisted provenance:', err);
      });
    window.electronAPI.apiRequest('/health')
      .then(data => setApiStatus(data?.error ? 'Backend disconnected' : (data?.mode || 'R/Seurat runtime connected')))
      .catch(() => setApiStatus('Backend disconnected'));
  }, [user?.email]);

  const updateActiveWorkspace = useCallback((updates) => {
    setWorkspaces(prev => {
      const copy = [...prev];
      copy[activeWsIndex] = { ...copy[activeWsIndex], ...updates };
      return copy;
    });
  }, [activeWsIndex]);

  const patchActiveWorkspace = useCallback((updater) => {
    setWorkspaces(prev => {
      const copy = [...prev];
      const current = copy[activeWsIndex];
      const updates = typeof updater === 'function' ? updater(current) : updater;
      copy[activeWsIndex] = { ...current, ...updates };
      return copy;
    });
  }, [activeWsIndex]);

  const refreshAnalysisObjects = useCallback(async (projectId) => {
    if (!user?.email || !projectId) {
      patchActiveWorkspace({ objects: [], selectedObjectIds: [] });
      return { objects: [], selectedObjectId: null };
    }

    setBackendModelStatus(prev => ({ ...prev, objectsLoading: true, error: null, objectCacheCleared: false }));
    try {
      const state = await loadProjectAnalysisObjectState(window.electronAPI, localStorage, user, projectId);
      patchActiveWorkspace(ws => ws.selectedProjectId !== projectId ? {} : ({
        objects: reconcileAnalysisObjectMetadata(ws.objects, state.objects),
        selectedObjectIds: state.selectedObjectId ? [state.selectedObjectId] : [],
        lastSelectedByProject: state.selectedObjectId
          ? { ...(ws.lastSelectedByProject || {}), [projectId]: state.selectedObjectId }
          : (ws.lastSelectedByProject || {}),
      }));
      setBackendModelStatus(prev => ({
        ...prev,
        objectsLoading: false,
        objectCacheCleared: state.cacheWasInvalid,
      }));
      return state;
    } catch (err) {
      console.error('[App] Failed to load analysis objects:', err);
      // An outage is not an authoritative deletion. Keep the selected live
      // object and its dirty state; access denials still remove the projection.
      if ([401, 403, 404].includes(err.status)) {
        patchActiveWorkspace(ws => ws.selectedProjectId === projectId ? { objects: [], selectedObjectIds: [] } : {});
      }
      setBackendModelStatus(prev => ({
        ...prev,
        objectsLoading: false,
        error: publicErrorMessage(err, 'Datasets are temporarily unavailable.'),
      }));
      return { objects: [], selectedObjectId: null, error: err };
    }
  }, [patchActiveWorkspace, user]);

  // A finished job can add or change saved versions (a pipeline run, a save,
  // a restore). Refresh the selected project's objects when one settles, so
  // the version list is current without a page reload. Jobs settling together
  // share one refresh.
  const selectedProjectIdRef = React.useRef(currentWs.selectedProjectId);
  selectedProjectIdRef.current = currentWs.selectedProjectId;
  useEffect(() => {
    let timer = null;
    const unsubscribe = onProjectJobSettled(({ projectId }) => {
      if (projectId !== selectedProjectIdRef.current) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (projectId === selectedProjectIdRef.current) refreshAnalysisObjects(projectId);
      }, 250);
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [refreshAnalysisObjects]);

  // Runs can finish while no page is watching them (for example after leaving
  // Pipelines). Opening the project list re-reads it so new results appear.
  const workspaceTabOpen = activeTab === 'workspace';
  useEffect(() => {
    if (workspaceTabOpen && selectedProjectIdRef.current) refreshAnalysisObjects(selectedProjectIdRef.current);
  }, [workspaceTabOpen, refreshAnalysisObjects]);

  const refreshProjects = useCallback(async () => {
    if (!user?.email) return;
    setBackendModelStatus(prev => ({ ...prev, projectsLoading: true, error: null, projectCacheCleared: false }));
    try {
      const state = await loadBackendProjectState(window.electronAPI, localStorage, user);
      patchActiveWorkspace(ws => ({
        projects: state.projects,
        selectedProjectId: state.selectedProjectId,
        ...(ws.selectedProjectId === state.selectedProjectId ? {} : {
          objects: [],
          selectedObjectIds: [],
          lastSelectedByProject: {},
        }),
      }));
      setBackendModelStatus(prev => ({
        ...prev,
        projectsLoading: false,
        projectCacheCleared: state.cacheWasInvalid,
      }));
      if (state.selectedProjectId) {
        await refreshAnalysisObjects(state.selectedProjectId);
      }
      return state;
    } catch (err) {
      console.error('[App] Failed to load projects:', err);
      if ([401, 403, 404].includes(err.status)) {
        patchActiveWorkspace({ projects: [], selectedProjectId: null, objects: [], selectedObjectIds: [] });
      } else {
        // Preserve the analysis during a transient outage, while withholding
        // cached mutation permissions until the project list can be verified.
        patchActiveWorkspace(ws => ({ projects: ws.projects.map(project => ({ ...project, role: null })) }));
      }
      setBackendModelStatus(prev => ({
        ...prev,
        projectsLoading: false,
        error: publicErrorMessage(err, 'Projects are temporarily unavailable.'),
      }));
      return { projects: [], selectedProjectId: null, error: err };
    }
  }, [patchActiveWorkspace, refreshAnalysisObjects, user]);

  useEffect(() => {
    if (!user?.email) return;
    refreshProjects();
  }, [refreshProjects, user?.email]);

  const handleSelectProject = useCallback(async (projectId) => {
    checkpointSaveRequestRef.current += 1;
    cacheSelectedProject(localStorage, user, projectId);
    patchActiveWorkspace({
      selectedProjectId: projectId,
      objects: [],
      selectedObjectIds: [],
    });
    await refreshAnalysisObjects(projectId);
  }, [patchActiveWorkspace, refreshAnalysisObjects, user]);

  const handleCreateProject = useCallback(async ({ name, description }) => {
    const project = await createProjectWithBackend(window.electronAPI, { name, description });
    cacheSelectedProject(localStorage, user, project.id);
    patchActiveWorkspace(ws => ({
      projects: [project, ...ws.projects.filter(p => p.id !== project.id)],
      selectedProjectId: project.id,
      objects: [],
      selectedObjectIds: [],
      lastSelectedByProject: {},
    }));
    return project;
  }, [patchActiveWorkspace, user]);

  const handleRenameProject = useCallback(async (projectId, name) => {
    const updated = await window.electronAPI.updateProject(projectId, { name });
    patchActiveWorkspace(ws => ({
      projects: ws.projects.map(p => (p.id === projectId ? { ...p, name: updated?.name || name } : p)),
    }));
  }, [patchActiveWorkspace]);

  const handleCreateAnalysisObjectForLoad = useCallback(async ({ projectId, displayName, sourceType, metadata }) => {
    if (!projectId) throw new Error('Select or create a backend project before loading data.');
    return createAnalysisObjectForLiveLoad(window.electronAPI, projectId, {
      displayName,
      sourceType,
      metadata,
    });
  }, []);

  const handleAnalysisObjectLoaded = useCallback((projectId, analysisObject, liveResult) => {
    const objectCard = mapBackendAnalysisObject(analysisObject, liveResult);
    cacheSelectedProject(localStorage, user, projectId);
    cacheSelectedAnalysisObject(localStorage, user, projectId, analysisObject.id);

    // Persist the live cell/feature/density counts as safe summary metadata so the
    // Workspace/Data Info card stays accurate after a refresh (live R state is
    // transient and not restored on reload). Fire-and-forget: the card already shows
    // the live counts this session; a failure here only affects the refreshed view.
    persistAnalysisObjectSummary(
      window.electronAPI, projectId, analysisObject.id, buildAnalysisObjectSummary(objectCard)
    ).catch(err => console.error('Failed to persist analysis object summary:', err));

    patchActiveWorkspace(ws => ({
      selectedProjectId: projectId,
      objects: [
        objectCard,
        ...ws.objects.filter(obj => obj.id !== analysisObject.id),
      ],
      selectedObjectIds: [analysisObject.id],
      lastSelectedByProject: {
        ...(ws.lastSelectedByProject || {}),
        [projectId]: analysisObject.id,
      },
    }));
  }, [patchActiveWorkspace, user]);

  // A DB-backed object must be created before R can accept its server-verified
  // private key. If that first load fails, the record holds no data, so remove
  // it rather than leave an empty dataset in the project. If the server keeps
  // it (it already holds data or results), show it selected so the owner gets
  // a concrete recovery action instead of an unexplained object later.
  const handleAnalysisObjectLoadFailed = useCallback(async (projectId, analysisObject) => {
    if (!projectId || !analysisObject?.id) return;
    try {
      const discarded = await window.electronAPI?.discardEmptyProjectAnalysisObject?.(projectId, analysisObject.id);
      if (discarded?.discarded) {
        patchActiveWorkspace(ws => ({
          objects: ws.objects.filter(obj => obj.id !== analysisObject.id),
          selectedObjectIds: (ws.selectedObjectIds || []).filter(id => id !== analysisObject.id),
        }));
        return;
      }
    } catch {
      // Kept by the server, or not reachable: fall through and show it.
    }
    const objectCard = mapBackendAnalysisObject(analysisObject);
    cacheSelectedProject(localStorage, user, projectId);
    cacheSelectedAnalysisObject(localStorage, user, projectId, analysisObject.id);
    patchActiveWorkspace(ws => ({
      selectedProjectId: projectId,
      objects: [
        objectCard,
        ...ws.objects.filter(obj => obj.id !== analysisObject.id),
      ],
      selectedObjectIds: [analysisObject.id],
      lastSelectedByProject: {
        ...(ws.lastSelectedByProject || {}),
        [projectId]: analysisObject.id,
      },
    }));
  }, [patchActiveWorkspace, user]);

  // This is a UI projection of a just-completed server-authorized restore/fork
  // job. It never grants access to another member's live R state; the worker
  // has already verified the requesting owner and selected the checkpoint.
  const handleLiveObjectAttached = useCallback((projectId, objectId) => {
    if (!projectId || !objectId) return;
    if (workflowContext.projectId === projectId && workflowContext.analysisObjectId === objectId) {
      delete workflowContext.resultCache;
    }
    setUnsavedLiveChanges(false);
    setLiveRecoveryNotice('');
    patchActiveWorkspace(ws => ({
      objects: markObjectAttached(ws.objects, objectId, projectId),
    }));
  }, [patchActiveWorkspace, workflowContext]);

  useEffect(() => {
    if (!unsavedLiveChanges) return undefined;
    const warnBeforeClose = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeClose);
    return () => window.removeEventListener('beforeunload', warnBeforeClose);
  }, [unsavedLiveChanges]);

  const handleSelectAnalysisObject = useCallback((projectId, objectId) => {
    checkpointSaveRequestRef.current += 1;
    // Restoring a checkpoint can replace live R state while retaining this ID.
    // Discard known result identities even when selection does not change.
    delete workflowContext.resultCache;
    cacheSelectedAnalysisObject(localStorage, user, projectId, objectId);
    patchActiveWorkspace(ws => ({
      selectedObjectIds: objectId ? [objectId] : [],
      lastSelectedByProject: objectId
        ? { ...(ws.lastSelectedByProject || {}), [projectId]: objectId }
        : (ws.lastSelectedByProject || {}),
    }));
  }, [patchActiveWorkspace, user, workflowContext]);

  const savedWorkScope = React.useRef(null);
  savedWorkScope.current = { userId: user?.id, projectId: currentWs?.selectedProjectId, workspaceId: currentWs?.id,
    objectId: datasetInfo?.id, unsavedLiveChanges, activeTab };
  const openOriginalObjectHistory = useCallback(async objectId => {
    const state = await prepareOriginalObjectHistory({ api: window.electronAPI, objectId,
      getScope: () => savedWorkScope.current, getTarget: getExecutionTargetSnapshot,
      getSelection: () => checkpointSaveRequestRef.current });
    patchActiveWorkspace(ws => ({ objects: reconcileAnalysisObjectMetadata(ws.objects, state.objects) }));
    if (state.selectObject) handleSelectAnalysisObject(state.projectId, objectId);
    setActiveTab('history');
  }, [patchActiveWorkspace, handleSelectAnalysisObject]);

  const openRetainedWorkflow = useCallback(async ({ snapshot, request, retry = false, isCurrent = () => true }) => {
    const before = { ...savedWorkScope.current }, target = getExecutionTargetSnapshot(), selection = checkpointSaveRequestRef.current;
    if (before.userId !== snapshot.ownerUserId || before.projectId !== snapshot.projectId) throw Object.assign(new Error('Choose the original saved workflow project before opening it.'), { code: 'TARGET_CHANGED' });
    const prepare = () => prepareOriginalObjectHistory({ api: window.electronAPI, objectId: snapshot.analysisObjectId,
      getScope: () => savedWorkScope.current, getTarget: getExecutionTargetSnapshot,
      getSelection: () => checkpointSaveRequestRef.current, allowDirtyRead: retry });
    let state = retry ? null : await prepare();
    if (!isCurrent()) throw Object.assign(new Error('The saved workflow view changed.'), { code: 'TARGET_CHANGED' });
    const result = validateWorkflowRestoration(await openWorkflowSnapshot(snapshot.projectId, snapshot.id, request), snapshot, request);
    const accepted = result?.restoration, instance = result?.currentInstance;
    if (!isCurrent()) return { ...result, navigationNote: 'The original open is confirmed. Your current view was kept; the saved snapshot was not applied again.' };
    if (!result.canEditWorking) return { ...result, navigationNote: 'The original open is confirmed. Your current project role allows inspection only; the working workflow was kept.' };
    if (retry) {
      try { state = await prepare(); }
      catch { return { ...result, navigationNote: 'The original open is confirmed. Its object could not be read for navigation; your current workspace and working workflow were kept.' }; }
    }
    const after = savedWorkScope.current;
    if (!isCurrent() || originalHistoryScopeChanged(before, after, target, getExecutionTargetSnapshot(), selection, checkpointSaveRequestRef.current)
        || after.unsavedLiveChanges && after.objectId !== snapshot.analysisObjectId) {
      return { ...result, navigationNote: 'The original open is confirmed. Your current workspace and unsaved live work were kept. Return to the saved workflow when ready.' };
    }
    if (!instance) return result;
    if (state.selectObject) workflowNavigation.current = { userId: before.userId, projectId: before.projectId, objectId: snapshot.analysisObjectId };
    patchActiveWorkspace(ws => ({ objects: reconcileAnalysisObjectMetadata(ws.objects, state.objects) }));
    if (state.selectObject) handleSelectAnalysisObject(state.projectId, snapshot.analysisObjectId);
    setActiveWorkflow(instance); setActiveTab(`workflow:${instance.package.tabs[0].id}`);
    setSavedWorkflowNotice(instance.state.generation !== accepted.generation
      ? 'The original saved-workflow open is confirmed. Its newer working state was kept; the snapshot was not reapplied.'
      : 'Opened the exact saved workflow. No analysis step was run.');
    return result;
  }, [patchActiveWorkspace, handleSelectAnalysisObject]);

  // Copies a saved version kept on another of the person's computers to the
  // server, then reopens it here once the copy is in place.
  const handleCopySavedVersion = useCallback(async (destination = 'server') => {
    const target = liveRecoveryCopy;
    const api = window.electronAPI || {};
    const toComputer = destination === 'computer';
    if (!target || !api.getAnalysisObjectPlacement
        || !(toComputer ? api.copyAnalysisObjectToComputer : api.copyAnalysisObjectToServer)) return;
    setLiveRecoveryCopy(null);
    setLiveReopening(true);
    const place = toComputer ? (target.computer?.name ? `"${target.computer.name}"` : 'your computer') : 'the server';
    setLiveRecoveryNotice(`Copying this saved version to ${place}. Large analyses can take several minutes…`);
    try {
      await (toComputer ? copySavedVersionToComputer : copySavedVersionToServer)(api, target.projectId, target.objectId);
      setLiveRecoveryOnOtherComputer(false);
      setLiveRecoveryNotice('Loading this saved version into your live session…');
      liveReopenTriedRef.current.delete(target.objectId);
      pipelineProbeKeyRef.current = null;
      setPipelineProbeRetry(value => value + 1);
    } catch (error) {
      setLiveRecoveryNotice(publicErrorMessage(error, 'The copy did not finish. Check that the runner is still running, then try again.'));
      setLiveRecoveryCopy(target);
    } finally {
      setLiveReopening(false);
    }
  }, [liveRecoveryCopy]);

  const handleSaveLiveAnalysis = useCallback(async () => {
    const projectId = datasetInfo?.projectId || currentWs.selectedProjectId;
    const objectId = datasetInfo?.id;
    if (!projectId || !objectId || checkpointSaveBusy) return;
    const requestId = ++checkpointSaveRequestRef.current;
    setCheckpointSaveState({ phase: 'saving', message: 'Saving the current analysis as an immutable version...', durableSaved: false });
    try {
      const saved = await saveAndOpenCurrentAnalysis(
        window.electronAPI,
        projectId,
        objectId,
        {
          onPhase: (phase) => {
            if (checkpointSaveRequestRef.current !== requestId) return;
            if (phase === 'opening') {
              setCheckpointSaveState({
                phase,
                message: 'Saved. Opening the durable version in your private workspace...',
                durableSaved: true,
              });
            }
          },
        }
      );
      if (checkpointSaveRequestRef.current !== requestId) return;
      await refreshAnalysisObjects(projectId);
      if (checkpointSaveRequestRef.current !== requestId) return;
      checkpointSaveOpenedObjectRef.current = saved.resultAnalysisObjectId;
      // The saved version continues this analysis: keep its step settings.
      carryTabParams(user?.email, objectId, saved.resultAnalysisObjectId);
      rememberTabScroll();
      handleSelectAnalysisObject(projectId, saved.resultAnalysisObjectId);
      handleLiveObjectAttached(projectId, saved.resultAnalysisObjectId);
      setUnsavedLiveChanges(false);
      setCheckpointSaveState({
        phase: 'completed',
        message: 'Saved and opened as a durable analysis version.',
        durableSaved: true,
      });
    } catch (error) {
      if (checkpointSaveRequestRef.current !== requestId) return;
      const durableSaved = error?.durableSaved === true;
      const stillPending = error?.code === 'JOB_POLL_TIMEOUT' && !durableSaved;
      setCheckpointSaveState({
        phase: stillPending ? 'pending' : 'error',
        message: publicErrorMessage(
          error,
          durableSaved
            ? 'The saved version exists, but it could not be opened. Open it from Runs & Results.'
            : 'The current analysis could not be saved. Review Runs & Results and try again.'
        ),
        durableSaved,
      });
    }
  }, [checkpointSaveBusy, currentWs.selectedProjectId, datasetInfo?.id, datasetInfo?.projectId, user?.email,
    handleLiveObjectAttached, handleSelectAnalysisObject, refreshAnalysisObjects]);

  // Changes save themselves once the analysis has been quiet for a moment,
  // like a document. A failed save waits for the person to try again.
  useEffect(() => {
    if (!unsavedLiveChanges || checkpointSaveBusy || checkpointSaveState.phase === 'error'
        || !hasAttachedLiveRObject(datasetInfo)) return undefined;
    const timer = setTimeout(() => {
      if (liveCallsRef.current > 0) setLiveActivity((count) => count + 1);
      else void handleSaveLiveAnalysis();
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [unsavedLiveChanges, checkpointSaveBusy, checkpointSaveState.phase, datasetInfo, liveActivity, handleSaveLiveAnalysis]);

  /**
   * Mark a pipeline step as complete and invalidate downstream steps if re-running.
   */
  // The step last run in the live analysis, so the header can name what the
  // analysis holds before the autosave gives the version its new name.
  const [lastLiveStep, setLastLiveStep] = useState(null);
  const markPipelineStep = useCallback((step, extraState = {}) => {
    setPipelineState(prev => {
      const next = { ...prev, [step]: true, ...extraState };
      // If re-running a step, invalidate everything downstream
      const stepIdx = PIPELINE_ORDER.indexOf(step);
      if (stepIdx >= 0) {
        for (let i = stepIdx + 1; i < PIPELINE_ORDER.length; i++) {
          next[PIPELINE_ORDER[i]] = false;
        }
      }
      return next;
    });
  }, []);

  /**
   * Reset pipeline after subsetting: QC metadata is per-cell and preserved in the
   * subset (standard Seurat practice), so qc stays true. Everything else resets.
   */
  const resetPipelineState = useCallback(() => {
    console.log('[Session] Resetting pipeline state due to session loss.');
    setPipelineState({
      qc: false,
      normalize: false,
      integrate: false,
      pca: false,
      cluster: false,
      annotate: false,
      umap: false,
      clusterCount: 0,
      clusterDims: 15,
    });
  }, []);

  const resetPipelineAfterSubset = useCallback(() => {
    setPipelineState({
      qc: true,          // inherited from parent — QC metrics are per-cell and preserved by Seurat subset()
      isSubset: true,    // flag so downstream steps know QC is optional / already applied
      normalize: false,
      integrate: false,
      pca: false,
      cluster: false,
      annotate: false,
      umap: false,
      clusterCount: 0,
      clusterDims: 15,
    });
  }, []);

  const handleSubsetCreated = useCallback(async (data, newName) => {
    const parentObj = currentWs.objects.find(o => o.id === datasetInfo?.id);
    const projId = parentObj?.projectId || currentWs.selectedProjectId;
    if (!projId || !datasetInfo?.id) {
      console.warn('[Subset] Cannot record subset without a selected backend project/object.');
      return;
    }
    
    const existingNames = currentWs.objects.filter(o => o.projectId === projId).map(o => o.name);
    let finalName = newName.trim() || 'Subset';
    let counter = 1;
    while (existingNames.includes(finalName)) {
      finalName = `${newName.trim() || 'Subset'} (${counter})`;
      counter++;
    }
    
    let created;
    try {
      created = await window.electronAPI.createProjectAnalysisObject(projId, {
        objectType: 'seurat',
        displayName: finalName,
        parentObjectId: datasetInfo.id,
        metadata: {
          sourceType: 'subset',
          liveState: 'private_transient',
          uiFlow: 'subset',
        },
      });
    } catch (err) {
      console.warn('[Subset] Failed to create backend analysis object:', err);
      return;
    }
    const newObj = {
      ...mapBackendAnalysisObject(created, data.result),
      isSubset: true,
      parentObjId: datasetInfo.id,
    };

    setWorkspaces(prev => {
      const copy = [...prev];
      const ws = copy[activeWsIndex];
      copy[activeWsIndex] = {
        ...ws,
        objects: [...ws.objects, newObj],
        selectedObjectIds: [newObj.id],
        lastSelectedByProject: {
          ...(ws.lastSelectedByProject || {}),
          [projId]: newObj.id
        }
      };
      return copy;
    });
    cacheSelectedAnalysisObject(localStorage, user, projId, newObj.id);
    
    const sanitizedEmail = (user?.email || '').replace(/[^a-zA-Z0-9]/g, '_');
    
    // 1. Copy tab parameters from parent to subset so settings (QC filters, etc.) are inherited
    if (sanitizedEmail && datasetInfo?.id) {
      const parentId = datasetInfo.id;
      const childId = newObj.id;
      ['qc', 'normalize', 'pca', 'cluster', 'umap', 'deg', 'annotate'].forEach(step => {
        const parentKey = `cairn_params_${step}_${sanitizedEmail}_${parentId}`;
        const childKey = `cairn_params_${step}_${sanitizedEmail}_${childId}`;
        const parentParams = localStorage.getItem(parentKey);
        if (parentParams) localStorage.setItem(childKey, parentParams);
      });
    }

    // 2. Persist the "subset-ready" pipeline state immediately.
    const initialSubsetPS = {
      qc: true,
      isSubset: true,
      qcSummary: pipelineState.qcSummary, // Inherit the stats report
      normalize: false,
      integrate: false,
      pca: false,
      cluster: false,
      annotate: false,
      umap: false,
      clusterCount: 0,
      clusterDims: 15,
    };
    setPipelineState(initialSubsetPS);
    setUnsavedLiveChanges(true);
    setCheckpointSaveState({ phase: 'idle', message: '', durableSaved: false });

    // The subset object is DB-backed metadata; live R state remains transient.
  }, [activeWsIndex, currentWs, datasetInfo, pipelineState.qcSummary, user]);

  // Calls that arrive while the analysis is being saved wait here.
  const checkpointSaveWaitersRef = useRef([]);
  const latestCallApiRef = useRef(null);
  const waitForCheckpointSave = useCallback(() => new Promise((resolve) => {
    const timer = setTimeout(() => {
      checkpointSaveWaitersRef.current = checkpointSaveWaitersRef.current.filter((entry) => entry !== finish);
      resolve(false);
    }, CHECKPOINT_SAVE_WAIT_MS);
    function finish() { clearTimeout(timer); resolve(true); }
    checkpointSaveWaitersRef.current.push(finish);
  }), []);
  useEffect(() => {
    if (checkpointSaveBusy) return;
    const waiting = checkpointSaveWaitersRef.current;
    checkpointSaveWaitersRef.current = [];
    waiting.forEach((finish) => finish());
  }, [checkpointSaveBusy]);

  const callApi = useCallback(async (path, options = {}, callOptions = {}) => {
    const {
      operation = '',
      step = '',
      parentIds = [],
      useCache = true,
      cacheParams = null,
      onlyIfCached = false,
    } = callOptions || {};
    // Ignore React SyntheticEvents (which are truthy) passed accidentally via onClick
    const forceOnlyIfCached = typeof onlyIfCached === 'boolean' ? onlyIfCached : false;
    // ── Cache key includes the R session ID so a fresh R process always
    // misses the cache and re-runs pipeline steps to rebuild global_obj.
    // We also include the object ID to strictly partition the cache when switching
    // or replacing datasets in the workspace.
    let effectiveCacheParams = cacheParams;
    if (useCache && cacheParams) {
      effectiveCacheParams = { ...cacheParams };
      if (rSessionId) effectiveCacheParams._rSession = rSessionId;
      if (datasetInfo?.id) effectiveCacheParams._objectId = datasetInfo.id;
    }

    // Reuse the exact lookup identity when saving. Parent provenance is part of
    // that identity, and generating it again adds a remote request per run.
    let cacheKey = null;
    let cacheKeyUnavailable = false;
    // The browser can prove which parameters produced a live step only after
    // observing that step run in this object/session. Unknown identities after
    // reload are cache misses until a fresh run establishes them.
    if (workflowContext.resultCache?.rSessionId !== rSessionId) {
      workflowContext.resultCache = { rSessionId, stepKeys: new Map(), liveRevision: null };
    }
    const resultCache = workflowContext.resultCache;

    // Stateful operations must run when requested: a historical result cannot
    // apply its parameters to the current R object. Hydrate a completed step
    // only after the server has confirmed it exists in this attached session.
    const canReadCache = !step || (forceOnlyIfCached
      && hasAttachedLiveRObject(datasetInfo) && pipelineState[step]);

    // 1. Check Cache First
    if (useCache && effectiveCacheParams) {
      try {
        cacheKey = await makeCacheKey(operation, effectiveCacheParams, currentWs.dataVersion, parentIds);
        const matchesLiveStep = !step || resultCache.stepKeys.get(step)?.cacheKey === cacheKey;
        const cached = canReadCache && matchesLiveStep ? await getCachedResult(cacheKey) : null;
        if (cached) {
          const prov = await (window.electronAPI?.getProvenance?.(cached.provenanceId));
          if (prov && workflowContext.active && workflowContext.resultCache === resultCache
              && (!step || (resultCache.stepKeys.get(step)?.cacheKey === cacheKey
                && resultCache.stepKeys.get(step)?.provenanceId === cached.provenanceId))) {
            // Reading a prior result never changes current live completion,
            // cluster settings, or object metadata.
            return {
              provenance: { ...prov, parentIds: prov.parentIds || parentIds },
              result: cached.result,
              _fromCache: true,
            };
          }
        }
      } catch {
        // Cache availability must not block an explicitly requested analysis.
        cacheKeyUnavailable = cacheKey === null;
      }
    }

    if (forceOnlyIfCached) return null;

    // A save reopens the analysis under a new id. Wait for it, then run with
    // the reopened analysis instead of refusing the click.
    if (checkpointSaveBusy) {
      const saved = await waitForCheckpointSave();
      if (!saved) return { error: 'Saving your analysis is taking longer than usual. Try again in a moment.' };
      return latestCallApiRef.current(path, options, callOptions);
    }

    // Durable project objects are safe to browse without a live R attachment.
    // Do not let hidden analysis tabs probe R merely because such an object is
    // selected; only cached results may be read until this user's private live
    // object has been attached explicitly.
    if (!hasAttachedLiveRObject(datasetInfo)) {
      return { error: 'Open this saved version in your private analysis workspace before continuing.' };
    }

    // 2. Fresh Fetch
    try {
      const stepIndex = PIPELINE_ORDER.indexOf(step);
      if (stepIndex >= 0) {
        // A failed mutation may still change R before returning an error. Once
        // dispatched, old identities stay invalid until a success proves one.
        for (const downstream of PIPELINE_ORDER.slice(stepIndex)) resultCache.stepKeys.delete(downstream);
      } else if (step || (options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase()))) {
        resultCache.stepKeys.clear();
      }
      options.headers = options.headers || {};
      if (datasetInfo?.id) {
        options.headers['X-Object-ID'] = datasetInfo.id;
      }
      liveCallsRef.current += 1;
      let data;
      try {
        data = await window.electronAPI.apiRequest(path, options);
      } finally {
        liveCallsRef.current -= 1;
        setLiveActivity((count) => count + 1);
      }
      if (!workflowContext.active) return data;
      if (data.execution_history?.status === 'unavailable') {
        setHistoryPersistenceNotice(HISTORY_PERSISTENCE_NOTICE);
      }
      const serverUnsaved = serverUnsavedLiveChanges(data.live_state);
      const responseRevision = data.live_state?.live_revision;
      const hasResponseRevision = Number.isSafeInteger(responseRevision);
      const olderResponse = hasResponseRevision && Number.isSafeInteger(resultCache.liveRevision)
        && responseRevision < resultCache.liveRevision;
      const currentResultContext = workflowContext.resultCache === resultCache && !olderResponse;
      if (currentResultContext && stepIndex < 0 && hasResponseRevision
          && responseRevision !== resultCache.liveRevision) {
        // A mutation outside the ordered pipeline can invalidate every live
        // result. Read-only responses at the same revision keep known keys.
        resultCache.stepKeys.clear();
      }
      if (hasResponseRevision && !olderResponse) {
        resultCache.liveRevision = responseRevision;
      }
      // Persist every completed attempt, but project only the newest confirmed
      // state into the live workspace. Recheck after asynchronous history writes:
      // another response or checkpoint attachment may have superseded this one.
      const canProjectLiveResult = () => workflowContext.active
        && workflowContext.resultCache === resultCache && !olderResponse
        && (!hasResponseRevision || resultCache.liveRevision === responseRevision);
      if (serverUnsaved !== null && canProjectLiveResult()) {
        setUnsavedLiveChanges(serverUnsaved);
        setLiveRecoveryNotice('');
      }
      if (data.error) throw responseError(data);

      if (data.provenance) {
        data.provenance.parentIds = parentIds;
        // Only the provenance record is stored; the result itself can be far
        // larger than the server accepts for a history entry.
        try { await saveProvenance({ provenance: data.provenance }); }
        catch { setHistoryPersistenceNotice(HISTORY_PERSISTENCE_NOTICE); }
        const projectId = datasetInfo?.projectId;
        const projectRole = (currentWs?.projects || []).find((project) => project.id === projectId)?.role;
        if (projectId && datasetInfo?.id && data.execution_history?.status !== 'recorded'
            && ['owner', 'admin', 'analyst'].includes(projectRole)
            && typeof window.electronAPI?.createProjectProvenance === 'function') {
          const projectPayload = buildProjectProvenancePayload(data.provenance, datasetInfo.id);
          const projectParents = (parentIds || [])
            .map((id) => projectProvenanceIds.current.get(`${projectId}:${id}`))
            .filter(Boolean);
          if (projectPayload && projectParents.length > 0) projectPayload.parentIds = projectParents;
          try {
            const created = await window.electronAPI.createProjectProvenance(projectId, projectPayload);
            if (created?.id && data.provenance.id) {
              projectProvenanceIds.current.set(`${projectId}:${data.provenance.id}`, created.id);
            }
          } catch {
            // The scientific operation has already completed in R. Project-level
            // provenance persistence is best-effort here so a transient history
            // write failure cannot cause the user to repeat a mutating operation.
            setHistoryPersistenceNotice(HISTORY_PERSISTENCE_NOTICE);
          }
        }

        if (workflowContext.active) {
          setProvenanceRecords(prev => {
            if (prev.some(p => p.id === data.provenance.id)) return prev;
            return canProjectLiveResult() ? [data.provenance, ...prev] : [...prev, data.provenance];
          });
        }

        if (canProjectLiveResult()) {
          updateActiveWorkspace({
            branches: {
              ...currentWs.branches,
              [currentWs.activeBranch]: data.provenance.id
            }
          });
        }

        if (step && canProjectLiveResult()) {
          const extraState = {};
          if (step === 'cluster') {
            if (data.result?.n_clusters) extraState.clusterCount = data.result.n_clusters;
            if (data.result?.dims_used)  extraState.clusterDims  = data.result.dims_used;
          }
          if (step === 'qc' && data.result) {
            extraState.qcSummary = data.result;
          }
          markPipelineStep(step, extraState);
          setLastLiveStep(step);
          setUnsavedLiveChanges(serverUnsaved ?? true);
          setCheckpointSaveState({ phase: 'idle', message: '', durableSaved: false });
          // QC: update workspace object cell count to post-filter value
          if (step === 'qc' && data.result?.post_filter_cells) {
            updateActiveWorkspace({
              objects: currentWs.objects.map((obj) =>
                currentWs.selectedObjectIds?.includes(obj.id)
                  ? { ...obj, cells: data.result.post_filter_cells }
                  : obj
              )
            });
          }
        }

        if (useCache && effectiveCacheParams && canProjectLiveResult()) {
          try {
            if (cacheKey !== null) {
              const cached = await setCachedResult(cacheKey, data.provenance.id, data.result);
              if (cached && stepIndex >= 0 && workflowContext.resultCache === resultCache
                  && (!hasResponseRevision || resultCache.liveRevision === responseRevision)) {
                resultCache.stepKeys.set(step, { cacheKey, provenanceId: data.provenance.id });
              }
            }
            else if (cacheKeyUnavailable) setHistoryPersistenceNotice(HISTORY_PERSISTENCE_NOTICE);
          } catch { setHistoryPersistenceNotice(HISTORY_PERSISTENCE_NOTICE); }
        }
      }
      return data;
    } catch (err) {
      // The R proxy admits one analytical request per user at a time and returns
      // 429 "R service is busy" for concurrent ones — an expected, retryable
      // condition, not an app fault. Log those quietly so genuine failures stay
      // visible as console errors.
      // A departed tab may cancel its read; do not turn that into analysis
      // failure feedback. The read owner discards this aborted response.
      if (options.signal?.aborted) return { error: 'Request cancelled.' };
      const msg = String(err?.message || '');
      if (/\bbusy\b|rate limit|too many/i.test(msg)) console.warn('[callApi] transient:', msg);
      else console.error(err);
      return { error: publicErrorMessage(err) };
    }
  }, [checkpointSaveBusy, waitForCheckpointSave, markPipelineStep, currentWs, updateActiveWorkspace, rSessionId, datasetInfo, workflowContext, pipelineState]);
  latestCallApiRef.current = callApi;

  const openProvenance = async (provId) => {
    const chain = await getProvenanceChain(provId);
    setDrawerChain(chain);
    setDrawerProvId(provId);
  };

  const clearAuthenticatedWorkspace = (notice = '') => {
    clearSubmissionRecovery();
    setLoggedOutNotice(notice);
    setUser(null);
    setAuthResolution('resolved');
    setActiveTab('workspace');
    setProvenanceRecords([]);
    setDrawerProvId(null);
    setDrawerChain(null);
    setRSessionId(null);
    setSessionCheckDone(false);
    setApiStatus('Checking backend');
    setWorkspaces([
      createEmptyWorkspace({ collaborators: ['me@lab.edu'] }),
    ]);
    setBackendModelStatus({
      projectsLoading: false,
      objectsLoading: false,
      error: null,
      projectCacheCleared: false,
      objectCacheCleared: false,
    });
  };

  const handleLogout = async () => {
    const result = await window.electronAPI?.logout?.();
    if (result?.error) {
      setApiStatus(result.error);
      return;
    }
    clearAuthenticatedWorkspace(result?.warning || '');
  };

  // ── Workspace Persistence ───────────────────────────────────────
  // Legacy cairn_ws_* localStorage keys are intentionally ignored here.
  // Backend projects and analysis-object rows are the authoritative workspace
  // model; localStorage only caches selected project/object IDs.
  // ────────────────────────────────────────────────────────────────

  // ── R Session / Pipeline Persistence ─────────────────────────────
  // Live R state is private and transient. A selected database object is never
  // treated as attached until the current R process confirms it.

  const verifiedRSessionRef = React.useRef(null);
  const SESSION_PROBE_MAX_RETRIES = 8;
  useEffect(() => {
    let active = true;
    setLiveRecoveryNotice('');
    if (!user?.email) {
      verifiedRSessionRef.current = null;
      setUnsavedLiveChanges(false);
      setSessionCheckDone(true);
      return undefined;
    }
    setSessionCheckDone(false);
    const savedSelection = consumeSavedObjectSelection(
      checkpointSaveOpenedObjectRef.current,
      datasetInfo?.id
    );
    checkpointSaveOpenedObjectRef.current = savedSelection.nextExpectedObjectId;
    if (!savedSelection.preserve) {
      checkpointSaveRequestRef.current += 1;
      setUnsavedLiveChanges(false);
      setCheckpointSaveState({ phase: 'idle', message: '', durableSaved: false });
    }
    // A version the save just opened in this R session continues the same
    // analysis: keep its steps and attachment while the probe confirms it,
    // instead of flashing "not open" and clearing every step mark.
    if (!savedSelection.preserve) resetPipelineState();
    if (datasetInfo?.id && !savedSelection.preserve) {
      const objectId = datasetInfo.id;
      patchActiveWorkspace(ws => ({
        objects: ws.objects.map(object => object.id === objectId
          ? { ...object, liveState: 'unknown' }
          : object),
      }));
    }
    // Right after the server restarts, R can still be reloading the last
    // analysis and answer this probe with an error or not at all. Retry for a
    // while instead of leaving every page waiting for a session that is there.
    let retryTimer = null;
    const probeSession = (attempt) => {
      window.electronAPI.apiRequest('/session-id')
        .then(data => {
          if (!active) return;
          if (!data?.sessionId) {
            if (attempt < SESSION_PROBE_MAX_RETRIES) {
              retryTimer = window.setTimeout(() => probeSession(attempt + 1), Math.min(500 * 2 ** attempt, 5000));
              return;
            }
            setSessionCheckDone(true);
            return;
          }
          const previous = verifiedRSessionRef.current;
          if (previous?.email === user.email && previous.sessionId !== data.sessionId) {
            setUnsavedLiveChanges(false);
            setCheckpointSaveState({ phase: 'idle', message: '', durableSaved: false });
          }
          verifiedRSessionRef.current = { email: user.email, sessionId: data.sessionId };
          setRSessionId(data.sessionId);
          setSessionCheckDone(true);
        })
        .catch(e => {
          if (!active) return;
          if (attempt < SESSION_PROBE_MAX_RETRIES) {
            retryTimer = window.setTimeout(() => probeSession(attempt + 1), Math.min(500 * 2 ** attempt, 5000));
            return;
          }
          console.warn('[Session] R session probe failed:', e);
          setRSessionId(null);
          resetPipelineState();
          setSessionCheckDone(true);
        });
    };
    probeSession(0);
    return () => { active = false; if (retryTimer) window.clearTimeout(retryTimer); };
  }, [user?.email, datasetInfo?.id, resetPipelineState, patchActiveWorkspace]);

  const datasetUploadedOnly = datasetInfo?.metadata?.source === 'dataset' && datasetInfo?.metadata?.scientific_output === false;
  // Nothing was ever saved for it (a load that failed), so there is no
  // saved version to reopen; offer loading again instead.
  const datasetNeverSaved = datasetInfo?.hasSavedVersion === false && !datasetUploadedOnly;
  // Explore and Results pages work on analyzed data. Uploaded files that no
  // pipeline has processed get the same "Not analyzed yet" card as the
  // workflow steps instead of controls that cannot work yet.
  const needsAnalyzedData = (page) => (datasetUploadedOnly && !liveReopening
    ? <LiveUnavailable uploadedOnly onOpenTab={setActiveTab} />
    : page);
  const pipelineProbeKeyRef = React.useRef(null);
  const pipelineProbeAttachedRef = React.useRef(false);
  const pipelineProbeAttemptsRef = React.useRef(0);
  const pipelineProbeAttemptsKeyRef = React.useRef(null);
  const pipelineProbeRetryTimeoutRef = React.useRef(null);
  const [pipelineProbeRetry, setPipelineProbeRetry] = useState(0);
  // R lost the open analysis: check again, which reloads the saved version.
  useEffect(() => {
    const lostObjectId = datasetInfo?.id;
    if (!liveObjectLost || !lostObjectId) return;
    liveReopenTriedRef.current.delete(lostObjectId);
    pipelineProbeKeyRef.current = null;
    setPipelineProbeRetry(value => value + 1);
  }, [liveObjectLost]); // eslint-disable-line react-hooks/exhaustive-deps
  // A version kept on a computer that was not connected (or not chosen) opens by
  // itself once analyses run somewhere else, such as on that computer again.
  const recoveryCompute = useComputeRunner(liveRecoveryOnOtherComputer && datasetInfo?.liveState === 'not_attached' ? user?.email : null);
  const recoveryWhere = recoveryCompute ? `${recoveryCompute.runner?.id || 'server'}:${recoveryCompute.runner ? recoveryCompute.runner.online : true}` : null;
  const recoveryWhereRef = React.useRef(null);
  useEffect(() => {
    if (!liveRecoveryOnOtherComputer) { recoveryWhereRef.current = null; return; }
    if (!recoveryWhere || recoveryWhereRef.current === recoveryWhere) return;
    const first = recoveryWhereRef.current === null;
    recoveryWhereRef.current = recoveryWhere;
    if (first) return;
    // The notice named a computer that was not connected; that has changed.
    setLiveRecoveryNotice('');
    setLiveRecoveryCopy(null);
    if (!recoveryWhere.endsWith(':true') || !datasetInfo?.id) return;
    liveReopenTriedRef.current.delete(datasetInfo.id);
    pipelineProbeKeyRef.current = null;
    setPipelineProbeRetry(value => value + 1);
  }, [liveRecoveryOnOtherComputer, recoveryWhere]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const objectId = datasetInfo?.id;
    if (!user?.email || !objectId || !sessionCheckDone) return;
    const key = `${user.email}:${objectId}:${rSessionId || 'unknown'}`;
    const probeAction = pipelineProbeAction({
      currentKey: pipelineProbeKeyRef.current,
      nextKey: key,
      serverAttached: pipelineProbeAttachedRef.current,
      liveState: datasetInfo?.liveState,
    });
    if (probeAction === 'skip') {
      return;
    }
    // The bridge can be gone during teardown (tests, or a window closing).
    if (!window.electronAPI?.apiRequest) return;
    if (pipelineProbeAttemptsKeyRef.current !== key) {
      pipelineProbeAttemptsKeyRef.current = key;
      pipelineProbeAttemptsRef.current = 0;
    }
    if (pipelineProbeKeyRef.current !== key) pipelineProbeAttachedRef.current = false;
    pipelineProbeKeyRef.current = key;
    let active = true;
    let completed = false;
    window.electronAPI.apiRequest('/pipeline-state', {
      headers: { 'X-Object-ID': objectId }
    }).then(state => {
      if (!active) return;
      completed = true;
      // A transient proxy/R failure (e.g. HTTP 429 "R service is busy", a network
      // blip, or a temporarily unreachable backend) comes back as { error } — NOT
      // as an authoritative "object does not exist". Treat it as retryable and
      // leave the current attachment intact; detaching a live object on a transient
      // error wrongly tears down a working session. Only an explicit exists:false
      // from the backend detaches the object.
      // The server does not let this account use the object in R (another
      // member's version): it is not open here, and retrying cannot change that.
      if (state?.code === 'ANALYSIS_OBJECT_NOT_FOUND') {
        pipelineProbeAttemptsRef.current = 0;
        pipelineProbeAttachedRef.current = false;
        resetPipelineState();
        finishLiveReload(false);
        patchActiveWorkspace(ws => ({
          objects: ws.objects.map(object => object.id === objectId ? { ...object, liveState: 'not_attached' } : object),
        }));
        return;
      }
      if (state?.error) {
        pipelineProbeKeyRef.current = null;
        if (pipelineProbeAttemptsRef.current < PIPELINE_PROBE_MAX_RETRIES) {
          pipelineProbeAttemptsRef.current += 1;
          const delay = pipelineProbeRetryDelay(pipelineProbeAttemptsRef.current, Math.random() * 250);
          pipelineProbeRetryTimeoutRef.current = window.setTimeout(() => setPipelineProbeRetry(value => value + 1), delay);
        }
        return;
      }
      if (state?.exists === false) {
        pipelineProbeAttemptsRef.current = 0;
        pipelineProbeAttachedRef.current = false;
        setUnsavedLiveChanges(false);
        resetPipelineState();
        const projectId = activeProjectIdForPipeline;
        const api = window.electronAPI || {};
        // An uploaded file that has not been analyzed has no saved version to
        // reopen; its card already says so, so there is nothing to warn about.
        if (datasetUploadedOnly) {
          finishLiveReload(false);
          setLiveRecoveryNotice('');
        } else if (datasetNeverSaved) {
          // The status bar and the Workspace next step explain an empty
          // dataset, so no floating notice repeats it.
          finishLiveReload(false);
          setLiveRecoveryNotice('');
        } else if (/^ao_/.test(objectId) && projectId && api.createProjectJob && api.getProjectJob && !liveReopenTriedRef.current.has(objectId)) {
          liveReopenTriedRef.current.add(objectId);
          setLiveReopening(true);
          setLiveRecoveryNotice('Loading this saved version into your live session…');
          reopenSavedVersion(api, projectId, objectId).then(({ ok, message, onOtherComputer, canCopyToServer, copyToComputer }) => {
            setLiveReopening(false);
            setLiveRecoveryOnOtherComputer(Boolean(onOtherComputer));
            setLiveRecoveryCopy(canCopyToServer ? { projectId, objectId, computer: copyToComputer } : null);
            finishLiveReload(Boolean(ok));
            if (ok) {
              setLiveRecoveryNotice('');
              pipelineProbeKeyRef.current = null;
              patchActiveWorkspace(ws => ({
                objects: markObjectAttached(ws.objects, objectId),
              }));
              setPipelineProbeRetry(value => value + 1);
            } else {
              setLiveRecoveryNotice(message || 'Live analysis is unavailable and the saved version could not be reopened automatically. Open it from Runs & Results to continue.');
            }
          });
        } else if (!liveReopenTriedRef.current.has(objectId)) {
          finishLiveReload(false);
          setLiveRecoveryNotice('Live analysis is unavailable. Open a saved version from Runs & Results to continue. Unsaved changes from the previous session are gone.');
        }
        patchActiveWorkspace(ws => ({
          objects: ws.objects.map(object => object.id === objectId ? { ...object, liveState: 'not_attached' } : object),
        }));
        return;
      }
      if (state?.exists !== true) {
        pipelineProbeKeyRef.current = null;
        return;
      }
      pipelineProbeAttemptsRef.current = 0;
      pipelineProbeAttachedRef.current = true;
      // It is open, so if R releases it later it may be reopened again.
      liveReopenTriedRef.current.delete(objectId);
      finishLiveReload(true);
      setLiveRecoveryNotice('');
      const serverUnsaved = serverUnsavedLiveChanges(state);
      if (serverUnsaved !== null) setUnsavedLiveChanges(serverUnsaved);
      patchActiveWorkspace(ws => ({
        objects: markObjectAttached(ws.objects, objectId),
      }));
      setPipelineState(prev => ({
        ...prev,
        qc: Boolean(state.has_qc),
        qcThresholds: recordedQcThresholds(state.qc_thresholds),
        normalize: Boolean(state.has_normalized),
        normalization: state.has_normalized ? {
          method: state.normalization_method === 'SCTransform' ? 'SCTransform' : state.normalization_method === 'LogNormalize' ? 'LogNormalize' : null,
          nVariable: Number.isInteger(state.n_variable_features) && state.n_variable_features > 0 ? state.n_variable_features : null,
        } : null,
        integrate: Boolean(state.has_integrated),
        pca: Boolean(state.has_pca),
        cluster: Boolean(state.has_clusters),
        umap: Boolean(state.has_umap),
        clusterCount: Number(state.n_clusters) || 0,
        clusterDims: Number(state.cluster_dims) || Number(state.pca_dims) || 15,
      }));
    }).catch(() => {
      if (!active) return;
      completed = true;
      pipelineProbeKeyRef.current = null;
      if (pipelineProbeAttemptsRef.current < PIPELINE_PROBE_MAX_RETRIES) {
        pipelineProbeAttemptsRef.current += 1;
        const delay = pipelineProbeRetryDelay(pipelineProbeAttemptsRef.current, Math.random() * 250);
        pipelineProbeRetryTimeoutRef.current = window.setTimeout(() => setPipelineProbeRetry(value => value + 1), delay);
      }
    });
    // Clear a pending retry if the effect re-runs (dataset/session change) or the
    // component unmounts, so a stale timer can't fire a probe against the wrong
    // object/session after switching.
    return () => {
      active = false;
      if (!completed && pipelineProbeKeyRef.current === key) pipelineProbeKeyRef.current = null;
      if (pipelineProbeRetryTimeoutRef.current) {
        window.clearTimeout(pipelineProbeRetryTimeoutRef.current);
        pipelineProbeRetryTimeoutRef.current = null;
      }
    };
  }, [user?.email, datasetInfo?.id, datasetInfo?.liveState, rSessionId, sessionCheckDone, pipelineProbeRetry, resetPipelineState, patchActiveWorkspace, activeProjectIdForPipeline, datasetUploadedOnly, datasetNeverSaved, finishLiveReload]);



  // Pipeline availability belongs to the server-verified private R session, not
  // the browser's provenance cache. Provenance can be incomplete for sessions
  // created by older releases or after a local cache reset; treating a partial
  // history as authoritative used to turn a completed PCA/cluster into a false
  // "Run PCA first" gate immediately after a downstream action. The pipeline
  // probe above and successful current-session actions are the only sources
  // allowed to change these live-state controls. Provenance remains available
  // for history, script viewing, and parent links without changing R state.
  // ────────────────────────────────────────────────────────────────

  // Project context for the figure editor on every plot page, and the
  // project whose shared gallery the badge counts.
  const activeFigureProjectId = datasetInfo?.projectId || currentWs?.selectedProjectId || null;
  const activeFigureProject = currentWs?.projects?.find(project => project.id === activeFigureProjectId);
  useEffect(() => { setFigureProjectId(activeFigureProjectId); }, [activeFigureProjectId]);
  // Another member's version: it can be viewed and branched from, not continued.
  const ownedByOther = Boolean(datasetInfo?.ownerUserId && user?.id && Number(datasetInfo.ownerUserId) !== Number(user.id));
  const figureProjectValue = React.useMemo(() => ({
    projectId: activeFigureProjectId,
    projectName: activeFigureProject?.name || '',
    canWrite: FIGURE_WRITE_ROLES.includes(activeFigureProject?.role),
    role: activeFigureProject?.role || null,
    ownedByOther,
    collections: figureCollections,
    notifySaved: () => setFigureRefreshToken((token) => token + 1),
  }), [activeFigureProjectId, activeFigureProject?.name, activeFigureProject?.role, ownedByOther, figureCollections]);

  if (!isLoggedIn && authResolution !== 'resolved') return (
    <div className="login-bg flex min-h-dvh items-center justify-center p-6 text-text">
      <div className="w-full max-w-sm text-center">
        <div className="nav-rail-mark mx-auto mb-4 flex h-10 w-10 items-center justify-center">
          <Microscope size={20} strokeWidth={1.75} aria-hidden="true" />
        </div>
        <h1 className="login-wordmark">{APP_NAME}</h1>
        {authResolution === 'checking' ? (
          <div role="status" className="mt-4 flex items-center justify-center gap-2 text-sm text-textMuted">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            Opening your workspace…
          </div>
        ) : (
          <div className="mt-4">
            <p role="alert" className="text-sm text-textMuted">We couldn’t check your session. Check your connection and try again.</p>
            <button type="button" className="btn btn-primary mt-5" onClick={retryAuth}>Retry</button>
          </div>
        )}
      </div>
    </div>
  );

  if (!isLoggedIn) return (
    <Login
      onLogin={(u) => {
        setLoggedOutNotice('');
        setUser(u || null);
        setAuthResolution('resolved');
      }}
      notice={loggedOutNotice}
      theme={theme}
      setTheme={setTheme}
    />
  );

  const handleDataVersionChange = (fn) => {
    updateActiveWorkspace({ dataVersion: (typeof fn === 'function' ? fn(currentWs.dataVersion) : fn) });
  };

  const renderContent = () => {
    const objKey = datasetInfo?.id ?? 'none';
    const galleryProjectId = datasetInfo?.projectId || currentWs.selectedProjectId || null;
    const galleryProject = currentWs.projects?.find(p => p.id === galleryProjectId);
    const getLatestId = (op) => provenanceRecords.find(r => r.operation === op)?.id;

    const activeProjectId = datasetInfo?.projectId || currentWs.selectedProjectId || currentWs.projects?.[0]?.id || null;
    const activeProjectSeed = currentWs.projects?.find(p => p.id === activeProjectId)?.seed || '';

    const props = {
      callApi,
      activeProjectSeed,
      datasetInfo,
      selectedObjects,
      currentProvId,
      // Stable parent IDs for each step to avoid downstream-triggered resets
      qcProvId: getLatestId('quality-control'),
      normProvId: getLatestId('normalize'),
      integrateProvId: getLatestId('integrate'),
      pcaProvId: getLatestId('pca'),
      clusterProvId: getLatestId('cluster'),
      degProvId: getLatestId('deg'),
      openProvenance,
      currentWs,
      updateActiveWorkspace,
      refreshProjects,
      pipelineState,
      theme,
      rSessionId,          // let components watch session changes directly
      sessionReady,        // gate: true only after R session restore completes
      // A Viewer cannot load a saved version into R, so analysis pages explain
      // that instead of asking for steps the role cannot run.
      liveUnavailable: datasetInfo?.liveState === 'not_attached'
        || (activeFigureProject?.role === 'viewer' && datasetInfo?.liveState !== 'attached'),
      uploadedOnly: datasetUploadedOnly,
      liveReopening,
      resetPipelineAfterSubset,
      // For per-object parameter persistence
      userEmail: user?.email ?? null,
      userId: user?.id ?? null,
      objectId: datasetInfo?.id ?? null,
      onOpenProjects: returnToWorkspace,
      onAddDataset: requestAddDataset,
      deploymentPolicy,
      activeProjectId,
      setActiveTab,
      onNavigateToUmap: () => setActiveTab('umap'),
      historyRefreshToken,
      onExpertRSubmitted: () => setHistoryRefreshToken((token) => token + 1),
      computeStatus,
      unsavedLiveChanges,
      onSaveCurrentAnalysis: handleSaveLiveAnalysis,
      checkpointSaveBusy,
    };

    return (
      <div className="relative w-full h-full bg-background">
        {activeWorkflow && activeTab.startsWith('workflow:') && <div className="h-full overflow-auto"><ErrorBoundary key={activeWorkflow.id} onReturn={returnToWorkspace}>
          {/* Its own boundary: without it the first lazy load suspends to the
              app-level boundary, which remounts the app and drops the workflow. */}
          <React.Suspense fallback={<div role="status" className="flex h-full items-center justify-center text-sm text-textMuted">Opening workflow…</div>}>
            <WorkflowWorkbench instance={activeWorkflow} projectId={activeWorkflow.projectId} userId={user?.id} activeTab={activeTab}
              onUpdate={updateWorkflow} enabled={deploymentPolicy.expertREnabled === true}
              onExit={() => { setActiveWorkflow(null); setActiveTab('pipeline-manager'); }} />
          </React.Suspense>
        </ErrorBoundary></div>}
        <ErrorBoundary key="workspace"><TabContent id="workspace" activeTab={activeTab}>
          <Workspace
            {...props}
            setDataVersion={handleDataVersionChange}
            workspaces={workspaces}
            setWorkspaces={setWorkspaces}
            activeWsIndex={activeWsIndex}
            setActiveWsIndex={setActiveWsIndex}
            setActiveTab={setActiveTab}
            addDatasetRequest={addDatasetRequest}
            onImportFiles={() => {
              setImportRequest(count => count + 1);
              setActiveTab('pipeline-manager');
            }}
            backendModelStatus={backendModelStatus}
            onSelectProject={handleSelectProject}
            onCreateProject={handleCreateProject}
            onRenameProject={handleRenameProject}
            onCreateAnalysisObjectForLoad={handleCreateAnalysisObjectForLoad}
            onAnalysisObjectLoaded={handleAnalysisObjectLoaded}
            onAnalysisObjectLoadFailed={handleAnalysisObjectLoadFailed}
            onSelectAnalysisObject={handleSelectAnalysisObject}
          />
        </TabContent></ErrorBoundary>
        <ErrorBoundary key="analyses" onReturn={returnToWorkspace}><TabContent id="analyses" activeTab={activeTab} contextKey={`${user?.id}:${activeProjectIdForPipeline}`}>
          <ResearchAnalyses
            userId={user?.id}
            projectId={activeProjectIdForPipeline}
            projectName={currentWs?.projects?.find(project => project.id === activeProjectIdForPipeline)?.name}
            role={currentWs?.projects?.find(project => project.id === activeProjectIdForPipeline)?.role}
            theme={theme}
            isActive={activeTab === 'analyses'}
            returnSignal={sidebarReselect.analyses || 0}
            onOpenWorkspace={() => setActiveTab('workspace')}
            onOpenAdvanced={() => setActiveTab('expert-r')}
            onOpenOriginal={openOriginalObjectHistory}
            onOpenWorkflow={openRetainedWorkflow}
          />
        </TabContent></ErrorBoundary>
        <ErrorBoundary key="pipeline-manager" onReturn={returnToWorkspace}><TabContent id="pipeline-manager" activeTab={activeTab}>
          <PipelineManager
            importRequest={importRequest}
            {...props}
            activePipeline={activePipeline}
            onPipelineSelectionChanged={handlePipelineSelectionChanged}
            onOpenWorkflow={instance => { if (workflowContext.active) { setActiveWorkflow(instance); setActiveTab(`workflow:${instance.package.tabs[0].id}`); } }}
            setActiveTab={setActiveTab}
            onSelectAnalysisObject={handleSelectAnalysisObject}
          />
        </TabContent></ErrorBoundary>
        <ErrorBoundary key="branches" onReturn={returnToWorkspace}><TabContent id="branches" activeTab={activeTab}><AnalysisBranches {...props} isActive={activeTab === 'branches'} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="study-design" onReturn={returnToWorkspace}><TabContent id="study-design" activeTab={activeTab}><StudyDesign {...props} isActive={activeTab === 'study-design'} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="expert-r" onReturn={returnToWorkspace}><TabContent id="expert-r" activeTab={activeTab}><ExpertR {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="compute" onReturn={returnToWorkspace}><TabContent id="compute" activeTab={activeTab}>
          <ComputeRunners isActive={activeTab === 'compute'} />
        </TabContent></ErrorBoundary>
        <ErrorBoundary key="account" onReturn={returnToWorkspace}><TabContent id="account" activeTab={activeTab}>
          <AccountSecurity
            user={user}
            isActive={activeTab === 'account'}
            onPasswordChanged={(updatedUser) => setUser(updatedUser)}
            onSessionInvalid={(message) => clearAuthenticatedWorkspace(message || 'Sign in again to continue.')}
          />
        </TabContent></ErrorBoundary>
        <ErrorBoundary key="inspect" onReturn={returnToWorkspace}><TabContent id="inspect" activeTab={activeTab}><Inspect key={objKey} globalTab={activeTab} labelRequest={labelRequest?.id === objKey ? labelRequest : null} obj={datasetInfo} workspaceObjects={currentWs.objects} onSubsetCreated={handleSubsetCreated} userEmail={user?.email} parentSessionPath={null} {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="lineage" onReturn={returnToWorkspace}><TabContent id="lineage" activeTab={activeTab}><LineageExplorer {...props} provenanceRecords={provenanceRecords} setProvenanceRecords={setProvenanceRecords} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="qc" onReturn={returnToWorkspace}><TabContent id="qc" activeTab={activeTab} contextKey={objKey}><QualityControl key={objKey} {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="normalize" onReturn={returnToWorkspace}><TabContent id="normalize" activeTab={activeTab} contextKey={objKey}><Normalization key={objKey} {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="pca" onReturn={returnToWorkspace}><TabContent id="pca" activeTab={activeTab} contextKey={objKey}><PCA key={objKey} {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="cluster" onReturn={returnToWorkspace}><TabContent id="cluster" activeTab={activeTab} contextKey={objKey}><Clustering key={objKey} {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="umap" onReturn={returnToWorkspace}><TabContent id="umap" activeTab={activeTab} contextKey={objKey}><UMAPView key={objKey} {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="featureplot" onReturn={returnToWorkspace}><TabContent id="featureplot" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<FeaturePlot key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="tissue" onReturn={returnToWorkspace}><TabContent id="tissue" activeTab={activeTab} contextKey={objKey}><TissueMap key={objKey} {...props} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="heatmap" onReturn={returnToWorkspace}><TabContent id="heatmap" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<HeatmapPlot key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="dotplot" onReturn={returnToWorkspace}><TabContent id="dotplot" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<DotPlot key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="explore" onReturn={returnToWorkspace}><TabContent id="explore" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<ExploratoryAnalysis key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="geneviewer" onReturn={returnToWorkspace}><TabContent id="geneviewer" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<GeneViewer key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="deg" onReturn={returnToWorkspace}><TabContent id="deg" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<DifferentialExpression key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="history" onReturn={returnToWorkspace}><TabContent id="history" activeTab={activeTab}><ProjectHistory {...props} refreshAnalysisObjects={refreshAnalysisObjects} onSelectAnalysisObject={handleSelectAnalysisObject} onLiveObjectAttached={handleLiveObjectAttached} setActiveTab={setActiveTab} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="enrichment" onReturn={returnToWorkspace}><TabContent id="enrichment" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<PathwayEnrichment key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="cellchat" onReturn={returnToWorkspace}><TabContent id="cellchat" activeTab={activeTab} contextKey={objKey}>{needsAnalyzedData(<CellChat key={objKey} {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="integrate" onReturn={returnToWorkspace}><TabContent id="integrate" activeTab={activeTab} contextKey={objKey}><BatchIntegration key={objKey} {...props} onAddLabels={() => { setLabelRequest({ id: objKey }); setActiveTab('inspect'); }} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="publication" onReturn={returnToWorkspace}><TabContent id="publication" activeTab={activeTab}><Publication {...props} isActive={activeTab === 'publication'}
          projectId={galleryProjectId} projectName={galleryProject?.name || ''} projectRole={galleryProject?.role || null}
          figureRefreshToken={figureRefreshToken}
          onOpenAnalysisObject={(projectId, objectId) => handleSelectAnalysisObject(projectId, objectId)} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="validation" onReturn={returnToWorkspace}><TabContent id="validation" activeTab={activeTab}>{needsAnalyzedData(<Validation {...props} />)}</TabContent></ErrorBoundary>
        <ErrorBoundary key="team" onReturn={returnToWorkspace}><TabContent id="team" activeTab={activeTab}><Collaborators {...props} workspaces={workspaces} setWorkspaces={setWorkspaces} activeWsIndex={activeWsIndex} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="agents" onReturn={returnToWorkspace}><TabContent id="agents" activeTab={activeTab}><AgentAccess {...props} isActive={activeTab === 'agents'} refreshAnalysisObjects={refreshAnalysisObjects} onSelectAnalysisObject={handleSelectAnalysisObject} setActiveTab={setActiveTab} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="diagnostics" onReturn={returnToWorkspace}><TabContent id="diagnostics" activeTab={activeTab}><Diagnostics apiStatus={apiStatus} /></TabContent></ErrorBoundary>
        <ErrorBoundary key="agent-notebook" onReturn={returnToWorkspace}><TabContent id="agent-notebook" activeTab={activeTab}><AgentNotebookPage {...props} setActiveTab={setActiveTab} isActive={activeTab === 'agent-notebook'} /></TabContent></ErrorBoundary>
        {/* Agent work filed under the open analysis tab, in a side panel. */}
        {activeProjectIdForPipeline && deploymentPolicy.demoMode !== true && (
          <React.Suspense fallback={null}>
            <AgentWorkDock projectId={activeProjectIdForPipeline} activeTab={activeTab} theme={theme}
              role={currentWs?.projects?.find((p) => p.id === activeProjectIdForPipeline)?.role || null}
              onOpenNotebook={() => setActiveTab('agent-notebook')} onOpenTab={setActiveTab} />
          </React.Suspense>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col sm:flex-row bg-background text-text overflow-hidden relative h-dvh w-screen">
      <a href="#main-content" onClick={(event) => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-1/2 focus:top-2 focus:-translate-x-1/2 focus:z-[100] focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:text-text focus:shadow-lg focus:outline focus:outline-2 focus:outline-primary">Skip to page content</a>
      <Sidebar
        activeTab={activeTab}
        setActiveTab={selectFromSidebar}
        apiStatus={apiStatus}
        computeStatus={computeStatus}
        records={provenanceRecords.length}
        currentProvId={currentProvId}
        openProvenance={openProvenance}
        workspaces={workspaces}
        setWorkspaces={setWorkspaces}
        activeWsIndex={activeWsIndex}
        setActiveWsIndex={setActiveWsIndex}
        selectedObjects={selectedObjects}
        user={user}
        onLogout={handleLogout}
        pipelineState={pipelineState}
        activePipeline={activePipeline}
        activeWorkflow={activeWorkflow}
        theme={theme}
        setTheme={setTheme}
        figuresCount={figuresCount}
        deploymentPolicy={deploymentPolicy}
      />
      <main className="flex-1 flex flex-col relative overflow-hidden min-h-0 min-w-0">
        <h1 className="sr-only">{APP_NAME} Workbench — {TAB_TITLES[activeTab] || 'Current view'}</h1>
        <div className="flex shrink-0 flex-col border-b border-border bg-surface lg:flex-row">
          <ExecutionTargetIndicator deploymentPolicy={deploymentPolicy} userId={user?.id} pageLabel={activeTab === 'compute' ? 'Compute' : activeTab === 'account' ? 'Account' : ''} projectId={activeProjectIdForPipeline} projectName={currentWs?.projects?.find(project => project.id === activeProjectIdForPipeline)?.name || ''} onOpenProjects={returnToWorkspace} onOpenCompute={() => setActiveTab('compute')} />
          <AnalysisStatusBar datasetInfo={datasetInfo} unsavedLiveChanges={unsavedLiveChanges} lastLiveStep={lastLiveStep}
            checkpointSaveState={checkpointSaveState} checkpointSaveBusy={checkpointSaveBusy}
            onSave={() => void handleSaveLiveAnalysis()} onOpenHistory={() => setActiveTab('history')}
            onOpenBranches={!deploymentPolicy?.demoMode && !ownedByOther && FIGURE_WRITE_ROLES.includes(activeFigureProject?.role)
              ? () => setActiveTab('branches') : undefined}
            reopening={liveReopening} />
        </div>
        <SubmissionRecoveryNotice userId={user?.id} projectId={activeProjectIdForPipeline} onOpen={() => setActiveTab('history')} />
        {/* Dismissible notices float over the page. */}
        <div className="pointer-events-none absolute bottom-4 right-4 z-40 flex w-[min(28rem,calc(100%-2rem))] flex-col gap-2">
          {savedWorkflowNotice && activeTab.startsWith('workflow:') && <div role="status" className="pointer-events-auto rounded-lg border border-border bg-surface px-4 py-2 text-xs text-text shadow-lg">
            {savedWorkflowNotice}<button type="button" className="ml-2 underline" onClick={() => setSavedWorkflowNotice('')}>Dismiss workflow notice</button>
          </div>}
          {historyPersistenceNotice && (
            <div role="alert" className="pointer-events-auto rounded-lg border border-amber-500/40 bg-surface px-3 py-2 text-sm text-text shadow-lg">
              {historyPersistenceNotice}
              <button type="button" onClick={() => setHistoryPersistenceNotice('')} className="btn btn-secondary ml-2 text-xs">Dismiss history notice</button>
            </div>
          )}
          {liveRecoveryNotice && !liveReopening && !['analyses', 'pipeline-manager'].includes(activeTab) && !activeTab.startsWith('workflow:') && (
            <div role="status" className="pointer-events-auto rounded-lg border border-border bg-surface px-4 py-2 text-xs text-text shadow-lg">
              {liveRecoveryNotice}
              {liveRecoveryCopy && (
                <>
                  {liveRecoveryCopy.computer && (
                    <button type="button" className="ml-2 font-bold underline" onClick={() => void handleCopySavedVersion('computer')}>
                      Copy to {liveRecoveryCopy.computer.name || 'this computer'}
                    </button>
                  )}
                  <button type="button" className="ml-2 font-bold underline" onClick={() => void handleCopySavedVersion('server')}>Copy to server</button>
                </>
              )}
              {(liveRecoveryOnOtherComputer
                ? <button type="button" className="ml-2 font-bold underline" onClick={() => setActiveTab('compute')}>Open Compute</button>
                : <button type="button" className="ml-2 font-bold underline" onClick={() => setActiveTab('history')}>Open Runs &amp; Results</button>)}
              <button type="button" className="ml-2 underline opacity-70" onClick={() => setLiveRecoveryNotice('')}>Dismiss</button>
            </div>
          )}
        </div>
        <FigureProjectProvider value={figureProjectValue}>
          <div id="main-content" tabIndex={-1} className="min-h-0 flex-1 focus:outline-none">{renderContent()}</div>
        </FigureProjectProvider>
      </main>

      <ProvenanceDrawer
        provId={drawerProvId}
        chain={drawerChain}
        onClose={() => { setDrawerProvId(null); setDrawerChain(null); }}
      />
    </div>
  );
}
