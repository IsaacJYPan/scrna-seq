import SeuratPipelineSettings from './SeuratPipelineSettings';
import { guessDonors } from './guessDonors';
import { applySampleSheet, sampleSheetTemplate } from '../sampleSheet';
import React, { useState } from 'react';
import { Ban, FileUp, Zap, Loader2, RefreshCw, Archive, FolderOpen, Laptop } from 'lucide-react';
import ServerDataFilePicker from './ServerDataFilePicker';
import ComputerFilePicker from './ComputerFilePicker';
import useComputeRunner from '../runtime/useComputeRunner';
import { downloadSeuratScript } from '../pipelines/seuratScript';
import InfoTip from './InfoTip';
import { mapBackendAnalysisObject } from '../backendWorkspaceModel';
import { publicErrorMessage } from '../publicError';
import { displayRunStatus, formatDate, parseErrorMessage, researcherRunNote } from './analysisRunDisplay';
import QueuedComputeNote from './QueuedComputeNote';
import { useSlurmTarget } from '../hooks/useSlurmTarget';
import {
  datasetReadyForWorkflow, datasetResearchStatus, summaryDisplayEntries, qcLossWarning, CLASSIC_VISIUM_REQUIRED_FILES,
  MAX_MULTI_SAMPLE_INPUTS, isValidMultiSampleLabel, datasetValidationMessages, defaultSampleName, multiSampleNextStep,
  MAX_SPATIAL_SECTIONS, defaultSectionName, spatialSectionsValid,
  safeMessage, isSupportedTenxH5File, isSupportedClassicVisiumZipFile, DEFAULT_SEURAT_PIPELINE_PARAMS, pipelineDefaults, pipelineDefaultsSummary,
  SEURAT_NUMERIC_CONTROLS, rawDatasetObjectName, scrubEmptyParams, runInputLabel, pipelineSettingProblems,
} from './seuratPipelinePanelModel';

export { runInputLabel, summaryDisplayEntries } from './seuratPipelinePanelModel';

const GENERIC_RUN_FAILURE_MESSAGE = 'The analysis server stopped while running the pipeline. Check the settings and run it again; if it fails again, open Status details.';


// The worker records "Handler failed." when it has no specific, user-safe reason.
function runFailureMessage(error) {
  const message = safeMessage(error?.message).trim();
  if (!message || /^handler failed\.?$/i.test(message)) return GENERIC_RUN_FAILURE_MESSAGE;
  return message;
}

// The sample sheet a researcher typed survives leaving the page (for example to
// review a QC preview). This is a per-browser convenience; the recorded design
// on a prepared result is the fallback that works anywhere.
function panelDraftKey(userId, projectId) {
  return projectId ? `seurat-panel-draft:${userId || 'anon'}:${projectId}` : '';
}

function readPanelDraft(userId, projectId) {
  const draftKey = panelDraftKey(userId, projectId);
  if (!draftKey) return null;
  try {
    const draft = JSON.parse(window.localStorage.getItem(draftKey) || 'null');
    return draft && typeof draft === 'object' && Array.isArray(draft.multiSampleRows) ? draft : null;
  } catch {
    return null;
  }
}

function writePanelDraft(userId, projectId, draft) {
  const draftKey = panelDraftKey(userId, projectId);
  if (!draftKey) return;
  try { window.localStorage.setItem(draftKey, JSON.stringify(draft)); } catch { /* storage unavailable */ }
}

function recordedSampleRows(objects = [], projectId) {
  const prepared = objects
    .filter(object => object?.projectId === projectId && Array.isArray(object?.metadata?.sampleDesign) && object.metadata.sampleDesign.length)
    .sort((a, b) => String(b.timestamp || b.createdAt || '').localeCompare(String(a.timestamp || a.createdAt || '')))[0];
  return prepared ? prepared.metadata.sampleDesign
    .filter(row => row && typeof row.datasetId === 'string')
    .map(row => ({
      datasetId: row.datasetId,
      sampleName: String(row.sampleName || ''),
      conditionName: String(row.conditionName || ''),
      donorCode: String(row.donorCode || ''),
      batch: String(row.batch || ''),
    })) : [];
}

function sampleSetObjectName(rows) {
  const conditions = new Set(rows.map(row => String(row.conditionName || '').trim().toLocaleLowerCase('en-US')).filter(Boolean));
  return `${rows.length} samples${conditions.size ? `, ${conditions.size} ${conditions.size === 1 ? 'condition' : 'conditions'}` : ''} · uploaded files`;
}


// Integration needs several samples and LogNormalize; never send it otherwise.
export function runParams(params, { preview = false, multiSample = false, spatial = false } = {}) {
  // Initial object creation otherwise removes cells before the QC plots.
  if (preview) return {
    stopAfter: 'qc', applyQcFilter: false, minCells: 0, minFeatures: 0,
    ...(spatial && params.binSizeUm ? { binSizeUm: params.binSizeUm } : {}),
  };
  const next = { ...params };
  if (!spatial || next.binSizeUm == null || next.binSizeUm === '') delete next.binSizeUm;
  if (!multiSample || next.normalizationMethod !== 'LogNormalize' || !next.integrationMethod || next.integrationMethod === 'none') {
    delete next.integrationMethod;
    delete next.integrationBatch;
  }
  // Spatial sections are always integrated by section, with Harmony.
  if (spatial) {
    delete next.integrationBatch;
    if (next.integrationMethod && next.integrationMethod !== 'harmony') delete next.integrationMethod;
  }
  return next;
}

function SpatialQcPreview({ summary, onReview }) {
  const sections = summary.diagnostics?.sampleQc || [];
  return (
    <section className="mt-4 space-y-3 text-sm" aria-label="Spot distributions">
      {sections.map((section, index) => (
        <div key={index} className="overflow-x-auto">
          <table className="w-full text-right text-xs tabular-nums">
            <caption className="mb-2 text-left font-semibold text-text">
              {section.sample || `Section ${index + 1}`} · {section.cells?.toLocaleString()} spots
            </caption>
            <thead><tr className="text-textMuted">
              <th className="text-left">Per spot</th><th>Min</th><th>25%</th><th>Median</th><th>75%</th><th>Max</th>
            </tr></thead>
            <tbody>
              {[['genes', 'Genes'], ['counts', 'RNA counts'], ['mitochondrial', 'MT RNA (%)']].map(([key, label]) => (
                <tr className="border-t border-border" key={key}>
                  <th className="py-1 text-left font-medium">{label}</th>
                  {['min', 'q25', 'median', 'q75', 'max'].map(stat => (
                    <td key={stat} className="pl-2">{section[key]?.[stat]?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {!sections.length && <p>Section distributions are unavailable for this run.</p>}
      {summary.percentMtAvailable === false && <p>Mitochondrial RNA is unavailable. Set its limit to 100% to skip that cutoff.</p>}
      <button type="button" className="btn btn-primary text-sm" onClick={onReview}>Review spatial filters</button>
    </section>
  );
}

function StatusPill({ label, tone = 'slate' }) {
  const tones = {
    green: 'bg-success/10 text-success border-success/30',
    blue: 'bg-primary/10 text-text border-primary/20',
    amber: 'bg-amber-500/10 text-amber-600 border-amber-500/30',
    slate: 'bg-slate-800 text-slate-300 border-slate-700',
  };
  return (
    <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${tones[tone] || tones.slate}`}>
      {label}
    </span>
  );
}

const approaches = [['import', 'Import data'], ['guided', 'Step-by-step analysis'], ['automatic', 'Run whole pipeline']];

const MULTI_SAMPLE_WORKFLOW = Object.freeze({
  datasetFileType: 'tenx_h5',
  jobType: 'seurat.multisample.v1',
  sourceType: 'tenx_h5_multisample_dataset',
  formatLabel: 'two or more 10x Genomics filtered feature-barcode matrix HDF5 files (.h5)',
  shortFormatLabel: 'Multi-sample 10x HDF5',
});

export function SeuratPipelinePanel({
  activeProjectId,
  selectedObject,
  currentWs,
  updateActiveWorkspace,
  onSelectAnalysisObject,
  setActiveTab,
  onAddDataset,
  importRequest,
  refreshToken = 0,
  datasetUploadsEnabled = true,
  canWriteProject = false,
  userId,
  pipelineState = null,
}) {
  const [analysisApproach, setAnalysisApproach] = useState('import');
  React.useEffect(() => {
    if (importRequest) setAnalysisApproach('import');
  }, [importRequest]);
  const approachId = React.useId();
  const [workflowMode, setWorkflowMode] = useState(() => readPanelDraft(userId, activeProjectId)?.workflowMode || 'scrna');
  const [datasets, setDatasets] = useState([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [multiSampleRows, setMultiSampleRows] = useState(() => readPanelDraft(userId, activeProjectId)?.multiSampleRows || []);
  // Spatial runs take one Visium bundle, or several sections analysed together.
  const [spatialSections, setSpatialSections] = useState([]);
  const draftProjectRef = React.useRef(activeProjectId);
  // The run status appears below the long settings form; bring it into view
  // after a submit so the researcher sees that the run started (or failed).
  const runRegionRef = React.useRef(null);
  const [revealRunTick, setRevealRunTick] = React.useState(0);
  React.useEffect(() => {
    if (revealRunTick) runRegionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [revealRunTick]);
  React.useEffect(() => {
    if (draftProjectRef.current === activeProjectId) return;
    draftProjectRef.current = activeProjectId;
    const draft = readPanelDraft(userId, activeProjectId);
    setWorkflowMode(draft?.workflowMode || 'scrna');
    setMultiSampleRows(draft?.multiSampleRows || []);
  }, [userId, activeProjectId]);
  React.useEffect(() => {
    if (draftProjectRef.current !== activeProjectId) return;
    writePanelDraft(userId, activeProjectId, { workflowMode, multiSampleRows });
  }, [userId, activeProjectId, workflowMode, multiSampleRows]);
  const [datasetStatus, setDatasetStatus] = useState({ loading: false, uploading: false, error: null });
  const [serverPickerOpen, setServerPickerOpen] = useState(false);
  const [serverChoice, setServerChoice] = useState(null);
  const [computerPickerOpen, setComputerPickerOpen] = useState(false);
  const [computerChoice, setComputerChoice] = useState(null);
  // Files can be added from a connected computer, where they stay.
  const compute = useComputeRunner(activeProjectId);
  const [job, setJob] = useState(null);
  const [loadJob, setLoadJob] = useState(null);
  const openedLoadJobIds = React.useRef(new Set());
  // A failed or canceled run will not produce a result or saved version.
  const runEnded = job?.status === 'failed' || job?.status === 'canceled' || job?.status === 'cancelled';
  const [logs, setLogs] = useState([]);
  const [artifacts, setArtifacts] = useState([]);
  const [jobStatus, setJobStatus] = useState({ launching: false, refreshing: false, error: null });
  // Compute target for Seurat runs: the installation worker, or the Slurm
  // cluster when this installation has one configured and reachable.
  const [runTarget, setRunTarget] = useState('local');
  const slurmTarget = useSlurmTarget(activeProjectId);
  React.useEffect(() => { setRunTarget('local'); }, [activeProjectId]);
  const [loadStatus, setLoadStatus] = useState({ launching: false, refreshing: false, error: null });
  const [params, setParams] = useState(() => ({ ...DEFAULT_SEURAT_PIPELINE_PARAMS }));
  // Settings someone changed are kept per project and kind of run, so a
  // reload does not quietly put the defaults back.
  const settingsKey = activeProjectId && userId ? `cairn_pipeline_settings_${userId}_${activeProjectId}_${workflowMode || 'scrna'}` : null;
  const settingsLoadedFor = React.useRef(null);
  React.useEffect(() => {
    if (!settingsKey || settingsLoadedFor.current === settingsKey) return;
    settingsLoadedFor.current = settingsKey;
    try {
      const saved = JSON.parse(window.localStorage.getItem(settingsKey) || 'null');
      const defaults = pipelineDefaults(workflowMode === 'spatial');
      if (saved && typeof saved === 'object') {
        const known = Object.fromEntries(Object.entries(saved).filter(([key]) => key in defaults));
        setParams({ ...defaults, ...known });
      }
    } catch { /* storage unavailable: defaults */ }
  }, [settingsKey, workflowMode]);
  React.useEffect(() => {
    if (!settingsKey || settingsLoadedFor.current !== settingsKey) return;
    try { window.localStorage.setItem(settingsKey, JSON.stringify(params)); } catch { /* storage unavailable */ }
  }, [settingsKey, params]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const spatialMode = workflowMode === 'spatial';
  const modeDefaults = pipelineDefaults(spatialMode);
  const changedSettingCount = Object.entries(modeDefaults)
    .filter(([key, value]) => {
      const current = params[key];
      // 0.80 and 0.8 are the same setting; only count real differences.
      if (typeof value === 'number' && current !== '' && current !== null && Number.isFinite(Number(current))) return Number(current) !== value;
      return String(current ?? '') !== String(value ?? '');
    }).length;
  // Switching between cells and tissue spots swaps the defaults, unless the
  // person already changed a setting.
  React.useEffect(() => {
    setParams(prev => {
      const other = pipelineDefaults(!spatialMode);
      const untouched = Object.entries(other).every(([key, value]) => String(prev[key] ?? '') === String(value ?? ''));
      return untouched ? { ...pipelineDefaults(spatialMode) } : prev;
    });
  }, [spatialMode]);
  const computerAvailable = Boolean(compute?.runner);
  const multiSampleMode = workflowMode === 'multisample';
  const workflow = spatialMode ? {
    datasetFileType: 'visium_zip',
    jobType: 'spatial.seurat.v1',
    sourceType: 'classic_visium_dataset',
    formatLabel: '10x Visium or Visium HD Space Ranger output as a ZIP',
    shortFormatLabel: 'Visium ZIP',
  } : multiSampleMode ? MULTI_SAMPLE_WORKFLOW : {
    datasetFileType: 'tenx_h5',
    jobType: 'seurat.pipeline.v1',
    sourceType: 'tenx_h5_dataset',
    formatLabel: '10x Genomics filtered feature-barcode matrix HDF5 (.h5)',
    shortFormatLabel: '10x HDF5',
  };

  const activeDataset = datasets.find(dataset => dataset.id === selectedDatasetId) || null;
  const runInput = runInputLabel({ job, multiSampleMode, multiSampleRows, activeDataset });
  const selectedMultiDatasets = multiSampleRows.map(row => datasets.find(dataset => dataset.id === row.datasetId));
  const severalSections = spatialMode && spatialSections.length > 1;
  const activeDatasetReady = multiSampleMode
    ? selectedMultiDatasets.length >= 2 && selectedMultiDatasets.every(datasetReadyForWorkflow)
    : severalSections
      ? spatialSections.every(section => datasetReadyForWorkflow(datasets.find(dataset => dataset.id === section.datasetId)))
      : datasetReadyForWorkflow(activeDataset);
  const multiSampleConditionCounts = multiSampleRows.reduce((counts, row) => {
    const condition = String(row.conditionName || '').trim().toLocaleLowerCase('en-US');
    if (condition) counts.set(condition, (counts.get(condition) || 0) + 1);
    return counts;
  }, new Map());
  // The same file selected twice would count one biological sample as two
  // replicates. Uploads carry a content checksum, so identical files are caught
  // even when they have different names.
  const duplicateMultiSampleFiles = (() => {
    const byChecksum = new Map();
    for (const dataset of selectedMultiDatasets) {
      if (!dataset?.sha256) continue;
      byChecksum.set(dataset.sha256, [...(byChecksum.get(dataset.sha256) || []), dataset]);
    }
    return [...byChecksum.values()].filter(group => group.length > 1)
      .map(group => group.map(dataset => dataset.originalFilename || dataset.name || 'dataset'));
  })();
  const multiSampleDesignValid = duplicateMultiSampleFiles.length === 0
    && multiSampleRows.length >= 2
    && multiSampleRows.length <= MAX_MULTI_SAMPLE_INPUTS
    && multiSampleRows.every(row => (
      isValidMultiSampleLabel(row.sampleName)
      && isValidMultiSampleLabel(row.conditionName)
      && isValidMultiSampleLabel(row.donorCode, { optional: true })
      && isValidMultiSampleLabel(row.batch, { optional: true })
    ))
    && new Set(multiSampleRows.map(row => String(row.sampleName || '').trim().toLocaleLowerCase('en-US'))).size === multiSampleRows.length
    && multiSampleConditionCounts.size >= 2;
  const projectHasDatasets = (currentWs.objects || []).some(object => object.projectId === activeProjectId);
  const inputObjects = (currentWs.objects || [])
    .filter(object => object.projectId === activeProjectId && object.datasetId === selectedDatasetId);
  const selectedInputObject = selectedObject?.projectId === activeProjectId && selectedObject?.datasetId === selectedDatasetId
    ? selectedObject
    : null;
  // Start from the raw file object when there is one, so a full run after a
  // QC preview hangs off the file, not off the preview.
  const isRawInput = object => object?.metadata?.source === 'dataset' && object?.metadata?.scientific_output === false;
  // A multi-condition run starts from the set of uploaded samples, recorded as
  // one object, never from whichever sample happens to be listed first.
  const sampleSetIds = multiSampleMode ? multiSampleRows.map(row => row.datasetId).sort() : [];
  const isSampleSet = object => Array.isArray(object?.metadata?.sampleDatasetIds);
  const sameSampleSet = object => isSampleSet(object)
    && object.metadata.sampleDatasetIds.length === sampleSetIds.length
    && [...object.metadata.sampleDatasetIds].sort().every((id, index) => id === sampleSetIds[index]);
  const inputObject = multiSampleMode
    ? (currentWs.objects || []).find(object => object.projectId === activeProjectId && isRawInput(object) && sameSampleSet(object)) || null
    : (isRawInput(selectedInputObject) && !isSampleSet(selectedInputObject) ? selectedInputObject : null)
      || inputObjects.find(object => isRawInput(object) && !isSampleSet(object))
      || (isSampleSet(selectedInputObject) ? null : selectedInputObject)
      || inputObjects.find(object => !isSampleSet(object)) || null;
  const resultObjectId = job?.resultAnalysisObjectId || artifacts.find(a => a.resultAnalysisObjectId)?.resultAnalysisObjectId || null;
  const resultObject = (currentWs.objects || []).find(object => object.id === resultObjectId) || null;
  const checkpointArtifact = artifacts.find(artifact => /checkpoint/i.test(artifact.artifactType || artifact.type || '')) || null;
  const summaryArtifact = artifacts.find(artifact => /summary|inspect/i.test(artifact.artifactType || artifact.type || '')) || null;
  const safeSummary = summaryArtifact?.metadata?.summary || summaryArtifact?.metadata?.objectSummary || job?.summary || null;
  const warnings = [
    ...(Array.isArray(job?.warnings) ? job.warnings : []),
    ...(Array.isArray(summaryArtifact?.metadata?.warnings) ? summaryArtifact.metadata.warnings : []),
  ];
  const checkpointAttached = (loadJob?.status === 'completed' && loadJob.analysisObjectId === resultObjectId) || resultObject?.liveState === 'attached';
  const loadCompleted = checkpointAttached;
  const loadJobErrorMessage = loadJob?.status === 'failed'
    ? publicErrorMessage(loadJob.error, 'Opening this saved version needs attention.')
    : null;
  const canContinueToDeg = Boolean(resultObjectId && checkpointAttached);
  const qcPreviewRun = safeSummary?.completedStage === 'qc' || (job?.parameters?.params?.stopAfter || job?.parameters?.stopAfter) === 'qc';
  const guidedReady = selectedObject?.projectId === activeProjectId && selectedObject?.liveState === 'attached';
  const hasRunActivity = Boolean(job || loadJob || jobStatus.launching || jobStatus.error || loadStatus.error);
  const changeApproachWithKeys = event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = approaches.findIndex(([mode]) => mode === analysisApproach);
    const delta = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1;
    const [next] = event.key === 'Home' ? approaches[0] : event.key === 'End' ? approaches.at(-1)
      : approaches[(index + delta + approaches.length) % approaches.length];
    selectApproach(next);
  };
  const openGuidedStep = route => {
    if (!guidedReady) return;
    onSelectAnalysisObject?.(activeProjectId, selectedObject.id);
    setActiveTab?.(route);
  };
  const inspectPipelineResult = () => {
    if (!canContinueToDeg) return;
    onSelectAnalysisObject?.(activeProjectId, resultObjectId);
    setActiveTab?.('qc');
  };

  // Files uploaded in this view. A list load that started before an upload
  // finished (switching mode for a multi-file upload starts one) keeps them.
  const uploadedHereRef = React.useRef(new Set());
  const loadDatasets = React.useCallback(async () => {
    if (!activeProjectId) {
      setDatasets([]);
      setSelectedDatasetId('');
      return;
    }
    const api = window.electronAPI || {};
    if (!api.listDatasets) return;
    setDatasetStatus(prev => ({ ...prev, loading: true, error: null }));
    try {
      const rows = await api.listDatasets(activeProjectId, { fileType: workflow.datasetFileType });
      const listed = Array.isArray(rows) ? rows : [];
      let next = listed;
      setDatasets(prev => {
        next = [...listed, ...prev.filter(dataset => uploadedHereRef.current.has(dataset.id)
          && !listed.some(row => row.id === dataset.id))];
        return next;
      });
      if (multiSampleMode) {
        setMultiSampleRows(prev => prev.filter(row => uploadedHereRef.current.has(row.datasetId)
          || listed.some(dataset => dataset.id === row.datasetId)));
      } else {
        setSelectedDatasetId(prev => (next.some(dataset => dataset.id === prev && datasetReadyForWorkflow(dataset))
          ? prev : (next.find(datasetReadyForWorkflow)?.id || '')));
      }
    } catch (error) {
      setDatasetStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setDatasetStatus(prev => ({ ...prev, loading: false }));
    }
  }, [activeProjectId, multiSampleMode, workflow.datasetFileType]);

  React.useEffect(() => {
    loadDatasets();
  }, [loadDatasets, refreshToken]);

  const upsertWorkspaceObject = React.useCallback((backendObject, { select = false, liveResult = {} } = {}) => {
    if (!backendObject?.id || typeof updateActiveWorkspace !== 'function') return null;
    const mapped = backendObject.isBackendAnalysisObject ? backendObject : mapBackendAnalysisObject(backendObject, liveResult);
    const nextObjects = [mapped, ...(currentWs.objects || []).filter(object => object.id !== mapped.id)];
    const updates = { objects: nextObjects };
    if (select) {
      updates.selectedObjectIds = [mapped.id];
      updates.lastSelectedByProject = {
        ...(currentWs.lastSelectedByProject || {}),
        [activeProjectId]: mapped.id,
      };
    }
    updateActiveWorkspace(updates);
    return mapped;
  }, [activeProjectId, currentWs.lastSelectedByProject, currentWs.objects, updateActiveWorkspace]);

  const ensureDatasetInputObject = async () => {
    if (inputObject?.id) return inputObject;
    const api = window.electronAPI || {};
    // The workspace list may not be loaded yet; reuse the raw input the
    // project already has rather than saving a second copy of it.
    if (api.listProjectAnalysisObjects) {
      try {
        const saved = (await api.listProjectAnalysisObjects(activeProjectId)).map(mapBackendAnalysisObject);
        const existing = saved.find(object => isRawInput(object) && (multiSampleMode
          ? sameSampleSet(object)
          : object.datasetId === selectedDatasetId && !isSampleSet(object)));
        if (existing) return upsertWorkspaceObject(existing) || existing;
      } catch {
        // Fall through and create the input; a duplicate is harmless.
      }
    }
    if (!api.createProjectAnalysisObject) {
      throw new Error('Preparing the input file is temporarily unavailable.');
    }
    const created = await api.createProjectAnalysisObject(activeProjectId, {
      datasetId: selectedDatasetId,
      objectType: 'matrix',
      displayName: multiSampleMode ? sampleSetObjectName(multiSampleRows) : rawDatasetObjectName(activeDataset),
      metadata: {
        source: 'dataset',
        sourceType: workflow.sourceType,
        datasetId: selectedDatasetId,
        fileType: activeDataset?.fileType || workflow.datasetFileType,
        supportedWorkflow: workflow.jobType,
        scientific_output: false,
        ...(multiSampleMode ? { sampleDatasetIds: sampleSetIds } : {}),
      },
    });
    return upsertWorkspaceObject(created) || mapBackendAnalysisObject(created);
  };

  const refreshJob = React.useCallback(async (jobId = job?.id) => {
    if (!activeProjectId || !jobId) return;
    const api = window.electronAPI || {};
    if (!api.getProjectJob || !api.getProjectJobLogs || !api.listProjectJobArtifacts) return;
    setJobStatus(prev => ({ ...prev, refreshing: true, error: null }));
    try {
      const [nextJob, logResponse, nextArtifacts] = await Promise.all([
        api.getProjectJob(activeProjectId, jobId),
        api.getProjectJobLogs(activeProjectId, jobId),
        api.listProjectJobArtifacts(activeProjectId, jobId),
      ]);
      setJob(nextJob || null);
      setLogs(Array.isArray(logResponse?.logs) ? logResponse.logs : []);
      setArtifacts(Array.isArray(nextArtifacts) ? nextArtifacts : []);
      if (nextJob?.resultAnalysisObjectId && api.getProjectAnalysisObject) {
        try {
          const result = await api.getProjectAnalysisObject(activeProjectId, nextJob.resultAnalysisObjectId);
          upsertWorkspaceObject(result);
        } catch {
          // The job/artifact metadata remains usable even if the optional UI cache refresh fails.
        }
      }
    } catch (error) {
      setJobStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setJobStatus(prev => ({ ...prev, refreshing: false }));
    }
  }, [activeProjectId, job?.id, upsertWorkspaceObject]);

  const cancelRun = async () => {
    const api = window.electronAPI || {};
    if (!job?.id || typeof api.cancelProjectJob !== 'function') return;
    setJobStatus(prev => ({ ...prev, canceling: true, error: null }));
    try {
      await api.cancelProjectJob(activeProjectId, job.id);
      await refreshJob(job.id);
    } catch (error) {
      setJobStatus(prev => ({ ...prev, error: publicErrorMessage(error, 'The run could not be canceled. Refresh it and try again.') }));
    } finally {
      setJobStatus(prev => ({ ...prev, canceling: false }));
    }
  };

  React.useEffect(() => {
    if (!job?.id || !['queued', 'running'].includes(job.status) || jobStatus.refreshing) return undefined;
    const timer = window.setTimeout(() => refreshJob(job.id), 2500);
    return () => window.clearTimeout(timer);
  }, [job?.id, job?.status, jobStatus.refreshing, refreshJob]);

  // Coming back to the page shows a run that is still waiting or running
  // for the selected input, instead of an empty run panel.
  React.useEffect(() => {
    if (job || !activeProjectId || !selectedDatasetId) return undefined;
    const api = window.electronAPI || {};
    if (typeof api.listProjectJobs !== 'function') return undefined;
    let active = true;
    Promise.resolve(api.listProjectJobs(activeProjectId, { datasetId: selectedDatasetId, jobType: workflow.jobType }))
      .then((jobs) => {
        if (!active || !Array.isArray(jobs)) return;
        const live = jobs
          .filter(item => ['queued', 'running'].includes(item?.status))
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
        if (live) refreshJob(live.id);
      })
      .catch(() => { /* the panel still works without the earlier run */ });
    return () => { active = false; };
  }, [activeProjectId, selectedDatasetId, workflow.jobType]); // eslint-disable-line react-hooks/exhaustive-deps

  const uploadDataset = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!canWriteProject) {
      setDatasetStatus(prev => ({ ...prev, error: 'Your project role is read-only and cannot upload input files.' }));
      return;
    }
    if (files.length === 0) return;
    // Choosing several .h5 files means several samples, whichever mode was showing.
    const switchToMulti = !spatialMode && !multiSampleMode && files.length > 1;
    if (switchToMulti) selectWorkflowMode('multisample');
    const asMulti = multiSampleMode || switchToMulti;
    const selectedFiles = asMulti ? files : files.slice(0, 1);
    if (asMulti && (switchToMulti ? 0 : multiSampleRows.length) + selectedFiles.length > MAX_MULTI_SAMPLE_INPUTS) {
      setDatasetStatus({
        loading: false,
        uploading: false,
        error: `A multi-condition run supports at most ${MAX_MULTI_SAMPLE_INPUTS} sample datasets.`,
      });
      return;
    }
    const unsupported = selectedFiles.some(file => (
      spatialMode ? !isSupportedClassicVisiumZipFile(file) : !isSupportedTenxH5File(file)
    ));
    if (unsupported) {
      setDatasetStatus({
        loading: false,
        uploading: false,
        error: spatialMode
          ? 'Unsupported for this pipeline: upload one 10x Visium or Visium HD Space Ranger output as a .zip file.'
          : 'Unsupported for this pipeline: upload a 10x Genomics filtered feature-barcode matrix HDF5 file with a .h5 extension.',
      });
      return;
    }
    const api = window.electronAPI || {};
    if (!api.uploadDataset) {
      setDatasetStatus(prev => ({ ...prev, error: 'Uploading input files is temporarily unavailable.' }));
      return;
    }
    setDatasetStatus({ loading: false, uploading: true, error: null });
    try {
      const knownDatasets = [...datasets];
      for (const file of selectedFiles) {
        const uploadWorkflow = switchToMulti ? MULTI_SAMPLE_WORKFLOW : workflow;
        const created = await api.uploadDataset(activeProjectId, file, {
          supportedWorkflow: uploadWorkflow.jobType,
          supportedFormat: uploadWorkflow.formatLabel,
        }, uploadWorkflow.datasetFileType);
        uploadedHereRef.current.add(created.id);
        setDatasets(prev => [created, ...prev.filter(dataset => dataset.id !== created.id)]);
        knownDatasets.push(created);
        if (asMulti) {
          setMultiSampleRows(prev => prev.some(row => (
            row.datasetId === created.id
            || (created.sha256 && knownDatasets.find(dataset => dataset.id === row.datasetId)?.sha256 === created.sha256)
          )) ? prev : [...prev, {
            datasetId: created.id,
            sampleName: defaultSampleName(created),
            conditionName: '',
            donorCode: '',
            batch: '',
          }]);
          setSelectedDatasetId(prev => prev || created.id);
        } else if (datasetReadyForWorkflow(created)) {
          setSelectedDatasetId(created.id);
        }
      }
    } catch (error) {
      setDatasetStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setDatasetStatus(prev => ({ ...prev, uploading: false }));
    }
  };

  // Adds an input file from a server folder the person was granted, for files
  // too large or too remote to upload through the browser.
  const addFromServerFolder = async () => {
    const api = window.electronAPI || {};
    if (!serverChoice || !api.addDatasetFromServerFolder) return;
    setDatasetStatus({ loading: false, uploading: true, error: null });
    try {
      const created = await api.addDatasetFromServerFolder(activeProjectId, {
        rootId: serverChoice.rootId, relativePath: serverChoice.file.relativePath, selectionToken: serverChoice.file.selectionToken,
      }, { supportedWorkflow: workflow.jobType, supportedFormat: workflow.formatLabel }, workflow.datasetFileType);
      setDatasets(prev => [created, ...prev.filter(dataset => dataset.id !== created.id)]);
      if (multiSampleMode) {
        setMultiSampleRows(prev => prev.some(row => row.datasetId === created.id) ? prev : [...prev, {
          datasetId: created.id, sampleName: defaultSampleName(created), conditionName: '', donorCode: '', batch: '',
        }]);
        setSelectedDatasetId(prev => prev || created.id);
      } else if (datasetReadyForWorkflow(created)) {
        setSelectedDatasetId(created.id);
      }
      setServerChoice(null);
      setServerPickerOpen(false);
    } catch (error) {
      setDatasetStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setDatasetStatus(prev => ({ ...prev, uploading: false }));
    }
  };

  // Adds an input file from a folder shared on the person's connected
  // computer. The file is copied there into the app's storage and stays on
  // that computer; analyses of it run there.
  const addFromComputer = async () => {
    const api = window.electronAPI || {};
    if (!computerChoice || !api.addDatasetFromComputer) return;
    setDatasetStatus({ loading: false, uploading: true, error: null });
    try {
      const created = await api.addDatasetFromComputer(activeProjectId, {
        folderId: computerChoice.folderId, folderName: computerChoice.folderName, relativePath: computerChoice.relativePath,
      }, { supportedWorkflow: workflow.jobType, supportedFormat: workflow.formatLabel }, workflow.datasetFileType);
      setDatasets(prev => [created, ...prev.filter(dataset => dataset.id !== created.id)]);
      if (multiSampleMode) {
        setMultiSampleRows(prev => prev.some(row => row.datasetId === created.id) ? prev : [...prev, {
          datasetId: created.id, sampleName: defaultSampleName(created), conditionName: '', donorCode: '', batch: '',
        }]);
        setSelectedDatasetId(prev => prev || created.id);
      } else if (datasetReadyForWorkflow(created)) {
        setSelectedDatasetId(created.id);
      }
      setComputerChoice(null);
      setComputerPickerOpen(false);
    } catch (error) {
      setDatasetStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setDatasetStatus(prev => ({ ...prev, uploading: false }));
    }
  };

  const checkAgain = async (dataset) => {
    const api = window.electronAPI || {};
    if (!api.checkComputerDatasetAgain) return;
    setDatasetStatus({ loading: false, uploading: true, error: null });
    try {
      const checked = await api.checkComputerDatasetAgain(activeProjectId, dataset.id);
      setDatasets(prev => prev.map(item => item.id === checked.id ? checked : item));
    } catch (error) {
      setDatasetStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setDatasetStatus(prev => ({ ...prev, uploading: false }));
    }
  };

  const removeUpload = async (dataset) => {
    const api = window.electronAPI || {};
    if (!api.removeDataset) return;
    const name = dataset.originalFilename || 'this file';
    if (!window.confirm(`Remove ${name} from this project? If no analysis has used it, the uploaded copy is deleted and cannot be brought back. If one has, the file is kept with that analysis and only leaves this list.`)) return;
    setDatasetStatus({ loading: false, uploading: true, error: null });
    try {
      await api.removeDataset(activeProjectId, dataset.id);
      setSpatialSections(prev => prev.filter(section => section.datasetId !== dataset.id));
      await loadDatasets();
    } catch (error) {
      setDatasetStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setDatasetStatus(prev => ({ ...prev, uploading: false }));
    }
  };

  // preview: stop after QC without filtering, so the thresholds can be chosen
  // from this dataset's distributions before the full run.
  const launchPipeline = async ({ preview = false } = {}) => {
    if (!canWriteProject) {
      setJobStatus(prev => ({ ...prev, error: 'Your project role is read-only and cannot start analysis jobs.' }));
      return;
    }
    if (!activeProjectId || !selectedDatasetId) return;
    const api = window.electronAPI || {};
    const createJob = spatialMode
      ? api.createSpatialSeuratPipelineJob
      : multiSampleMode
        ? api.createMultiSampleSeuratPipelineJob
        : api.createSeuratPipelineJob;
    if (!createJob) {
      setJobStatus(prev => ({ ...prev, error: 'This approved workflow is temporarily unavailable.' }));
      return;
    }
    setJobStatus({ launching: true, refreshing: false, error: null });
    setLoadJob(null);
    setLoadStatus({ launching: false, refreshing: false, error: null });
    setLogs([]);
    setArtifacts([]);
    try {
      const input = await ensureDatasetInputObject();
      const created = await createJob(activeProjectId, {
        datasetId: selectedDatasetId,
        ...(multiSampleMode ? { samples: multiSampleRows } : {}),
        ...(severalSections ? { sections: spatialSections.map(section => ({ ...section, sampleName: section.sampleName.trim() })) } : {}),
        analysisObjectId: input.id,
        params: preview ? runParams(params, { preview, spatial: spatialMode }) : fullParams,
        ...(!spatialMode && runTarget === 'slurm' ? { executionTarget: 'slurm' } : {}),
      });
      setJob(created);
      setRevealRunTick((tick) => tick + 1);
      await refreshJob(created.id);
    } catch (error) {
      setJobStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
      setRevealRunTick((tick) => tick + 1);
    } finally {
      setJobStatus(prev => ({ ...prev, launching: false }));
    }
  };

  const refreshLoadJob = React.useCallback(async (jobId = loadJob?.id) => {
    if (!activeProjectId || !jobId) return;
    const api = window.electronAPI || {};
    if (!api.getProjectJob) return;
    setLoadStatus(prev => ({ ...prev, refreshing: true, error: null }));
    try {
      const nextJob = await api.getProjectJob(activeProjectId, jobId);
      setLoadJob(nextJob || null);
      if (nextJob?.status === 'completed' && resultObjectId) {
        const existing = (currentWs.objects || []).find(object => object.id === resultObjectId);
        if (existing) upsertWorkspaceObject({ ...existing, liveState: 'attached' });
        // Opening a saved version makes it the active analysis, so the
        // workflow pages show this result rather than the previous one.
        if (!openedLoadJobIds.current.has(nextJob.id)) {
          openedLoadJobIds.current.add(nextJob.id);
          onSelectAnalysisObject?.(activeProjectId, resultObjectId);
        }
      }
    } catch (error) {
      setLoadStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setLoadStatus(prev => ({ ...prev, refreshing: false }));
    }
  }, [activeProjectId, currentWs.objects, loadJob?.id, onSelectAnalysisObject, resultObjectId, upsertWorkspaceObject]);

  React.useEffect(() => {
    if (!loadJob?.id || !['queued', 'running'].includes(loadJob.status) || loadStatus.refreshing) return undefined;
    const timer = window.setTimeout(() => refreshLoadJob(loadJob.id), 2500);
    return () => window.clearTimeout(timer);
  }, [loadJob?.id, loadJob?.status, loadStatus.refreshing, refreshLoadJob]);

  const loadCheckpoint = async () => {
    if (!activeProjectId || !resultObjectId) return;
    const api = window.electronAPI || {};
    if (!api.createProjectJob) {
      setLoadStatus(prev => ({ ...prev, error: 'Opening a saved version is temporarily unavailable.' }));
      return;
    }
    setLoadStatus({ launching: true, refreshing: false, error: null });
    try {
      const created = await api.createProjectJob(activeProjectId, {
        jobType: 'checkpoint.load.v1',
        analysisObjectId: resultObjectId,
        parameters: {},
      });
      setLoadJob(created);
      await refreshLoadJob(created.id);
    } catch (error) {
      setLoadStatus(prev => ({ ...prev, error: parseErrorMessage(error) }));
    } finally {
      setLoadStatus(prev => ({ ...prev, launching: false }));
    }
  };

  // A run watched here until it finished opens its result, so the workspace
  // moves to the new version instead of staying on the one it replaced.
  const watchedJobIds = React.useRef(new Set());
  const autoOpenedJobIds = React.useRef(new Set());
  React.useEffect(() => {
    if (!job?.id) return;
    if (['queued', 'running'].includes(job.status)) { watchedJobIds.current.add(job.id); return; }
    if (job.status !== 'completed' || !watchedJobIds.current.has(job.id) || autoOpenedJobIds.current.has(job.id)) return;
    if (!resultObjectId || checkpointAttached || loadStatus.launching || ['queued', 'running'].includes(loadJob?.status)) return;
    autoOpenedJobIds.current.add(job.id);
    void loadCheckpoint();
  });

  const continueToDeg = () => {
    if (!canContinueToDeg) return;
    onSelectAnalysisObject?.(activeProjectId, resultObjectId);
    setActiveTab('deg');
  };

  // One run at a time from this panel: a second click while the first waits
  // would only queue a duplicate behind it.
  const runInFlight = job?.status === 'queued' || job?.status === 'running';
  const settingProblems = pipelineSettingProblems(params);
  // Min and max detected genes are flagged together when they conflict; that is one mistake, not two.
  const settingProblemCount = Object.keys(settingProblems).length
    - (settingProblems.minFeaturesFilter && settingProblems.maxFeaturesFilter ? 1 : 0);
  const inputReady = !!selectedDatasetId && !datasetStatus.uploading && !datasetStatus.loading && activeDatasetReady
    && (!severalSections || spatialSectionsValid(spatialSections))
    && (!multiSampleMode || multiSampleDesignValid);
  const canPreview = canWriteProject && !!activeProjectId && inputReady && !jobStatus.launching && !runInFlight;
  const canLaunch = canPreview && settingProblemCount === 0;
  const fullParams = scrubEmptyParams(runParams(params, { multiSample: multiSampleMode || severalSections, spatial: spatialMode }));
  const inputLabel = multiSampleMode ? sampleSetObjectName(multiSampleRows)
    : severalSections ? `${spatialSections.length} sections` : activeDataset?.originalFilename || activeDataset?.id;
  const targetSelector = slurmTarget && !spatialMode && (
    <label className="mt-4 block space-y-1 text-xs font-bold text-textMuted">Run on
      <select aria-label="Run on" value={runTarget} onChange={(event) => setRunTarget(event.target.value)}
        className="w-full max-w-xs rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
        <option value="local">This installation</option>
        <option value="slurm">Slurm cluster{slurmTarget.partition ? ` (${slurmTarget.partition})` : ''}</option>
      </select>
    </label>
  );
  const selectApproach = mode => {
    setAnalysisApproach(mode);
    document.getElementById(`${approachId}-${mode}-tab`)?.focus();
  };

  const previewSpatial = (
    <button type="button" className="btn btn-secondary text-sm" disabled={!canPreview}
      onClick={() => launchPipeline({ preview: true })}>Preview spatial QC</button>
  );

  const selectWorkflowMode = (nextMode) => {
    if (nextMode === workflowMode) return;
    setWorkflowMode(nextMode);
    setDatasets([]);
    setSelectedDatasetId('');
    setMultiSampleRows(nextMode === 'multisample' ? recordedSampleRows(currentWs.objects, activeProjectId) : []);
    setSpatialSections([]);
    setJob(null);
    setLoadJob(null);
    setLogs([]);
    setArtifacts([]);
    setDatasetStatus({ loading: false, uploading: false, error: null });
    setJobStatus({ launching: false, refreshing: false, error: null });
    setLoadStatus({ launching: false, refreshing: false, error: null });
  };

  const continueToStudyDesign = () => {
    if (!canContinueToDeg) return;
    onSelectAnalysisObject?.(activeProjectId, resultObjectId);
    setActiveTab('study-design');
  };

  const toggleMultiSampleDataset = (dataset) => {
    const alreadySelected = multiSampleRows.some(row => row.datasetId === dataset.id);
    if (!alreadySelected && multiSampleRows.length >= MAX_MULTI_SAMPLE_INPUTS) {
      setDatasetStatus(prev => ({
        ...prev,
        error: `A multi-condition run supports at most ${MAX_MULTI_SAMPLE_INPUTS} sample datasets.`,
      }));
      return;
    }
    setMultiSampleRows(prev => {
      const exists = prev.some(row => row.datasetId === dataset.id);
      return exists
        ? prev.filter(row => row.datasetId !== dataset.id)
        : [...prev, {
          datasetId: dataset.id,
          sampleName: defaultSampleName(dataset),
          conditionName: '',
          donorCode: '',
          batch: '',
        }];
    });
  };

  const toggleSpatialSection = (dataset) => {
    const exists = spatialSections.some(section => section.datasetId === dataset.id);
    if (!exists && spatialSections.length >= MAX_SPATIAL_SECTIONS) {
      setDatasetStatus(prev => ({ ...prev, error: `A spatial run takes at most ${MAX_SPATIAL_SECTIONS} sections.` }));
      return;
    }
    const next = exists
      ? spatialSections.filter(section => section.datasetId !== dataset.id)
      : [...spatialSections, { datasetId: dataset.id, sampleName: defaultSectionName(dataset) }];
    setSpatialSections(next);
    setSelectedDatasetId(next[0]?.datasetId || '');
  };
  // A dataset chosen elsewhere (after an upload or a refresh) counts as the one section.
  React.useEffect(() => {
    if (!spatialMode || !selectedDatasetId || spatialSections.length) return;
    const dataset = datasets.find(item => item.id === selectedDatasetId);
    if (dataset) setSpatialSections([{ datasetId: dataset.id, sampleName: defaultSectionName(dataset) }]);
  }, [spatialMode, selectedDatasetId, spatialSections.length, datasets]);
  const renameSpatialSection = (datasetId, sampleName) => {
    setSpatialSections(prev => prev.map(section => (section.datasetId === datasetId ? { ...section, sampleName } : section)));
  };

  const [sampleSheet, setSampleSheet] = useState({ text: '', result: null });
  // Donor and batch are optional; show them when asked for or already filled.
  const [extraSampleFieldsOpen, setExtraSampleFieldsOpen] = useState(false);
  const showExtraSampleFields = extraSampleFieldsOpen || multiSampleRows.some(row => row.donorCode || row.batch);
  const donorGuess = multiSampleMode ? guessDonors(multiSampleRows) : null;
  const applyDonorGuess = () => {
    setMultiSampleRows(prev => prev.map(row => (donorGuess.has(row.datasetId) ? { ...row, donorCode: donorGuess.get(row.datasetId) } : row)));
    setExtraSampleFieldsOpen(true);
  };
  const knownConditionNames = [...new Set(multiSampleRows.map(row => row.conditionName.trim()).filter(Boolean))];
  const conditionListId = `${approachId}-condition-names`;
  const applyPastedSampleSheet = () => {
    const result = applySampleSheet(sampleSheet.text, multiSampleRows, datasets);
    setMultiSampleRows(result.rows);
    setSampleSheet(prev => ({ ...prev, result }));
  };
  const updateMultiSampleRow = (datasetId, field, value) => {
    setMultiSampleRows(prev => prev.map(row => (
      row.datasetId === datasetId ? { ...row, [field]: value } : row
    )));
  };

  React.useEffect(() => {
    if (!multiSampleMode) return;
    setSelectedDatasetId(multiSampleRows[0]?.datasetId || '');
  }, [multiSampleMode, multiSampleRows]);

  return (
    <section data-testid="seurat-pipeline-panel">
      <h3 className="sr-only">Seurat analysis</h3>
      {/* A mode choice inside the page's Seurat tab: segmented, so it does not
          read as a second row of page tabs. */}
      <div className="segmented" role="tablist" aria-label="Analysis approach">
        {approaches.map(([mode, label]) => (
          <button key={mode} type="button" role="tab" id={`${approachId}-${mode}-tab`}
            aria-controls={`${approachId}-${mode}-panel`} aria-selected={analysisApproach === mode}
            tabIndex={analysisApproach === mode ? 0 : -1} onKeyDown={changeApproachWithKeys}
            onClick={() => setAnalysisApproach(mode)}
            className="segmented-option transition-colors"
          >{label}</button>
        ))}
      </div>

      {!activeProjectId ? (
        <div className="mt-5 rounded border border-dashed border-border p-5 text-sm text-textMuted">
          Select or create a project before uploading data or running the Seurat workflow.
        </div>
      ) : (
        <div className="mt-5 space-y-5">
          {!canWriteProject && (
            <div className="rounded border border-border bg-surface px-3 py-2 text-sm text-textMuted" role="note">
              This project is read-only for your role. You can review workflow settings and results, but only an owner, administrator, or analyst can upload data or start a run.
            </div>
          )}
          <div role="tabpanel" id={`${approachId}-import-panel`} aria-labelledby={`${approachId}-import-tab`}
            hidden={analysisApproach !== 'import'} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3"><span className="text-sm text-textMuted" aria-hidden="true">Data type</span><div className="segmented" role="group" aria-label="Data type">
            <button
              type="button"
              aria-pressed={workflowMode === 'scrna'}
              onClick={() => selectWorkflowMode('scrna')}
              className="segmented-option"
            >
              Single-cell RNA, one sample
            </button>
            <button
              type="button"
              aria-pressed={multiSampleMode}
              onClick={() => selectWorkflowMode('multisample')}
              className="segmented-option"
            >
              Single-cell RNA, several samples
            </button>
            <button
              type="button"
              aria-pressed={spatialMode}
              onClick={() => selectWorkflowMode('spatial')}
              className="segmented-option"
            >
              Spatial transcriptomics (Visium)
            </button>
              </div></div>
            </div>
            <div className="border-t border-border pt-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5">
                    <h4 className="font-semibold text-text">Input files</h4>
                    <InfoTip label="Accepted input files">
                      <span className="block">Supported format: {workflow.formatLabel}.</span>
                      {multiSampleMode && <span className="block">Use one file per biological sample and assign its condition below.</span>}
                      {spatialMode && <span className="block">For Visium HD, zip the outs folder (or binned_outputs) so it includes square_008um or square_016um. Xenium is not accepted.</span>}
                    </InfoTip>
                  </div>
                  {!(datasetUploadsEnabled && canWriteProject) && <p className="mt-1 text-xs text-textMuted">
                    {canWriteProject ? 'Uploads are turned off on this server.' : 'Read-only project; uploads are disabled for your role.'}
                  </p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                {datasetUploadsEnabled && canWriteProject ? <label className="btn btn-primary inline-flex cursor-pointer items-center gap-2 text-sm">
                  <FileUp size={16} />
                  {datasetStatus.uploading
                    ? 'Uploading...'
                    : spatialMode
                      ? 'Upload Visium .zip'
                      : multiSampleMode ? 'Upload sample .h5 files' : 'Upload 10x .h5 files'}
                  <input
                    data-testid="seurat-pipeline-upload"
                    type="file"
                    accept={spatialMode ? '.zip' : '.h5'}
                    multiple={!spatialMode}
                    className="sr-only"
                    disabled={datasetStatus.uploading || !canWriteProject}
                    onChange={uploadDataset}
                  />
                </label> : null}
                {datasetUploadsEnabled && canWriteProject && (
                  <button type="button" className="btn btn-secondary inline-flex items-center gap-2 text-sm" aria-expanded={serverPickerOpen}
                    onClick={() => { setServerPickerOpen(open => !open); setServerChoice(null); setComputerPickerOpen(false); }}>
                    <FolderOpen size={16} /> From a server folder
                  </button>
                )}
                {datasetUploadsEnabled && canWriteProject && computerAvailable && (
                  <button type="button" className="btn btn-secondary inline-flex items-center gap-2 text-sm" aria-expanded={computerPickerOpen}
                    onClick={() => { setComputerPickerOpen(open => !open); setComputerChoice(null); setServerPickerOpen(false); }}>
                    <Laptop size={16} /> From your computer
                  </button>
                )}
                </div>
              </div>
              {computerPickerOpen && (
                <div className="mb-3 space-y-3 rounded border border-border bg-background p-3">
                  <p className="text-xs text-textMuted">
                    Files in folders you shared from {compute?.runner?.name ? `"${compute.runner.name}"` : 'your computer'}. The file is not uploaded: it stays on that computer, and analyses of it run there.
                  </p>
                  <ComputerFilePicker projectId={activeProjectId} extensions={[spatialMode ? '.zip' : '.h5']} selected={computerChoice}
                    onSelect={setComputerChoice} disabled={datasetStatus.uploading} />
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="btn btn-primary text-sm" disabled={!computerChoice || datasetStatus.uploading} onClick={() => void addFromComputer()}>
                      {datasetStatus.uploading ? 'Adding…' : computerChoice ? `Add ${computerChoice.name}` : 'Choose a file'}
                    </button>
                    <button type="button" className="btn btn-secondary text-sm" onClick={() => { setComputerPickerOpen(false); setComputerChoice(null); }}>Cancel</button>
                  </div>
                </div>
              )}
              {serverPickerOpen && (
                <div className="mb-3 space-y-3 rounded border border-border bg-background p-3">
                  <p className="text-xs text-textMuted">Folders on this server that an administrator shared with you for this project. The file is copied into the project like an upload.</p>
                  <ServerDataFilePicker projectId={activeProjectId} userId={userId} available={canWriteProject && userId != null} disabled={datasetStatus.uploading}
                    allowedExtensions={[spatialMode ? '.zip' : '.h5']} sizeLimitBytes={Number.MAX_SAFE_INTEGER}
                    unsupportedLabel={spatialMode ? 'Choose a Visium .zip bundle' : 'Choose a 10x .h5 file'}
                    onSelect={value => setServerChoice(value)}
                    onAuthority={allowed => { if (!allowed) setDatasetStatus(prev => ({ ...prev, error: 'No server folder is shared with you for this project. Ask an administrator, or upload the file instead.' })); }}
                    onError={failure => { if (failure) setDatasetStatus(prev => ({ ...prev, error: failure.message })); }} />
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="btn btn-primary text-sm" disabled={!serverChoice || datasetStatus.uploading} onClick={() => void addFromServerFolder()}>
                      {datasetStatus.uploading ? 'Adding…' : serverChoice ? `Add ${serverChoice.file.name}` : 'Choose a file'}
                    </button>
                    <button type="button" className="btn btn-secondary text-sm" onClick={() => { setServerPickerOpen(false); setServerChoice(null); }}>Cancel</button>
                  </div>
                </div>
              )}
              {datasetStatus.error && (
                <div className="mb-3 rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
                  {safeMessage(datasetStatus.error)}
                </div>
              )}
              {datasets.length === 0 ? (
                <p className="text-sm text-textMuted">
                  {spatialMode
                    ? 'No files yet. For each tissue section, zip the Space Ranger output folder (outs) and upload the ZIP.'
                    : multiSampleMode
                      ? 'No files yet. Upload the filtered_feature_bc_matrix.h5 file from each Cell Ranger sample.'
                      : 'No files yet. Upload the filtered_feature_bc_matrix.h5 file from your Cell Ranger output.'}
                </p>
              ) : (
                <div className="space-y-2">
                  {multiSampleMode && multiSampleRows.length > 1 && (
                    <details className="rounded border border-border bg-surface p-3 text-sm">
                      <summary className="cursor-pointer font-semibold text-text">Paste a sample sheet</summary>
                      <p className="mt-2 text-xs text-textMuted">
                        One line per file: file name, condition, donor, batch (donor and batch optional), separated by tabs or commas.
                        Copy the lines below into a spreadsheet, fill them in, and paste them back.
                      </p>
                      <textarea
                        className="input mt-2 h-40 w-full font-mono text-xs"
                        aria-label="Sample sheet"
                        spellCheck={false}
                        placeholder={'file\tcondition\tdonor\tbatch\nsample_A.h5\tcontrol\tD1\nsample_B.h5\ttreated\tD1'}
                        value={sampleSheet.text}
                        onChange={event => setSampleSheet({ text: event.target.value, result: null })}
                      />
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button type="button" className="btn btn-secondary text-sm" disabled={!sampleSheet.text.trim()} onClick={applyPastedSampleSheet}>Fill samples</button>
                        <button type="button" className="btn btn-secondary text-sm" onClick={() => setSampleSheet({ text: sampleSheetTemplate(multiSampleRows, datasets), result: null })}>Start from current values</button>
                        {sampleSheet.result && (
                          <span className="text-xs text-textMuted" role="status">
                            Filled {sampleSheet.result.filled} of {multiSampleRows.length} samples.
                            {sampleSheet.result.unmatched.length > 0 && ` No selected file matches: ${sampleSheet.result.unmatched.join(', ')}.`}
                            {sampleSheet.result.missingCondition.length > 0 && ` No condition given for: ${sampleSheet.result.missingCondition.join(', ')}.`}
                          </span>
                        )}
                      </div>
                    </details>
                  )}
                  {multiSampleMode && multiSampleRows.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-textMuted">
                      <span>Give each sample a condition. <InfoTip label="About sample labels">Samples with the same condition are grouped as replicates. Each cell carries its sample, condition, donor and batch labels.</InfoTip></span>
                      <label className="inline-flex items-center gap-2">
                        <input type="checkbox" checked={showExtraSampleFields} disabled={showExtraSampleFields && !extraSampleFieldsOpen}
                          onChange={event => setExtraSampleFieldsOpen(event.target.checked)} />
                        Also record donor and batch
                      </label>
                      <datalist id={conditionListId}>
                        {knownConditionNames.map(name => <option key={name} value={name} />)}
                      </datalist>
                    </div>
                  )}
                  {donorGuess && (
                    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-text">
                      <span>
                        The same donors appear in more than one condition ({[...new Set(donorGuess.values())].join(', ')}).
                        Recording them lets comparisons look at changes within each donor.
                      </span>
                      <button type="button" className="btn btn-secondary text-xs" onClick={applyDonorGuess}>Record donors</button>
                    </div>
                  )}
                  {multiSampleMode && multiSampleRows.length > 0 && (
                    <div aria-hidden="true" className="hidden px-3 text-xs font-medium text-textMuted sm:flex sm:gap-3">
                      <span className="w-[34%] pl-7">File</span>
                      <span className={`grid flex-1 gap-2 ${showExtraSampleFields ? 'grid-cols-4' : 'grid-cols-2'}`}>
                        <span>Sample name</span><span>Condition</span>
                        {showExtraSampleFields && <><span>Donor (optional)</span><span>Batch (optional)</span></>}
                      </span>
                      {canWriteProject && <span className="w-20 shrink-0" />}
                    </div>
                  )}
                  {spatialMode && datasets.length > 1 && (
                    <p className="text-xs text-textMuted">
                      Select one section, or up to {MAX_SPATIAL_SECTIONS} sections to analyse them together. Each section keeps its own tissue image.
                    </p>
                  )}
                  {datasets.map(dataset => {
                    const designRow = multiSampleRows.find(row => row.datasetId === dataset.id);
                    const section = spatialSections.find(item => item.datasetId === dataset.id);
                    const selected = multiSampleMode ? Boolean(designRow) : spatialMode ? Boolean(section) : selectedDatasetId === dataset.id;
                    return (
                      <div key={dataset.id} className={`rounded border border-border bg-surface p-3 hover:border-primary/40 ${multiSampleMode ? 'sm:flex sm:items-start sm:gap-3 sm:py-2' : 'relative'}`}>
                        <label className={`flex cursor-pointer items-start gap-3 ${multiSampleMode ? 'sm:w-[34%] sm:pt-2' : 'pr-24'}`}>
                          <input
                            type={multiSampleMode || spatialMode ? 'checkbox' : 'radio'}
                            name="seurat-pipeline-dataset"
                            checked={selected}
                            disabled={dataset.validationStatus === 'invalid' || dataset.uploadStatus === 'failed'}
                            onChange={() => (multiSampleMode
                              ? toggleMultiSampleDataset(dataset)
                              : spatialMode ? toggleSpatialSection(dataset) : setSelectedDatasetId(dataset.id))}
                            className="mt-1"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-bold text-text">{dataset.originalFilename || dataset.name || 'Uploaded file'}</span>
                            <span className="mt-1 block text-xs text-textMuted">
                              {dataset.metadata?.spatial?.layout === 'visium_hd'
                                ? `Visium HD · ${(dataset.metadata.spatial.binSizesUm || []).join(' and ')} µm bins · `
                                : multiSampleMode ? null : `${workflow.shortFormatLabel} · `}{datasetResearchStatus(dataset)}
                              {dataset.storedOnRunnerId && ` · On ${dataset.storedOnRunnerId === compute?.runner?.id && compute.runner.name ? `"${compute.runner.name}"` : 'another computer'}`}
                            </span>
                            {dataset.validationStatus === 'invalid' && (
                              <span className="mt-2 block text-xs text-danger">
                                {datasetValidationMessages(dataset)[0]
                                  ? safeMessage(datasetValidationMessages(dataset)[0])
                                  : 'This upload did not pass format validation.'}
                              </span>
                            )}
                          </span>
                        </label>
                        {dataset.validationStatus === 'invalid' && dataset.storedOnRunnerId && canWriteProject && (
                          <button type="button" className="btn btn-secondary mt-2 ml-7 text-xs" disabled={datasetStatus.uploading}
                            onClick={() => checkAgain(dataset)}>
                            Check again
                          </button>
                        )}
                        {canWriteProject && (
                          <button type="button" className={`btn btn-ghost text-xs ${multiSampleMode ? 'ml-7 mt-2 sm:order-last sm:ml-auto sm:mt-0 sm:w-20 sm:shrink-0' : 'absolute right-2 top-2'}`}
                            aria-label={`Remove ${dataset.originalFilename || 'file'}`} disabled={datasetStatus.uploading}
                            onClick={() => removeUpload(dataset)}>
                            Remove
                          </button>
                        )}
                        {severalSections && section && (
                          <label className="mt-3 block border-t border-border pt-3 text-xs text-textMuted">
                            Section name
                            <input className="input mt-1 w-full sm:w-72" maxLength={40} aria-label={`Section name for ${dataset.originalFilename || dataset.id}`}
                              value={section.sampleName} onChange={event => renameSpatialSection(dataset.id, event.target.value)} />
                          </label>
                        )}
                        {multiSampleMode && designRow && (
                          <div className={`mt-3 grid grid-cols-1 gap-2 border-t border-border pt-3 sm:mt-0 sm:flex-1 sm:border-t-0 sm:pt-0 ${showExtraSampleFields ? 'sm:grid-cols-4' : 'sm:grid-cols-2'}`}>
                            <label className="text-xs text-textMuted">
                              <span className="sm:sr-only">Sample name</span>
                              <input className="input mt-1 w-full sm:mt-0" aria-label={`Sample name for ${dataset.originalFilename || dataset.id}`} value={designRow.sampleName} onChange={event => updateMultiSampleRow(dataset.id, 'sampleName', event.target.value)} />
                            </label>
                            <label className="text-xs text-textMuted">
                              <span className="sm:sr-only">Condition</span>
                              <input className="input mt-1 w-full sm:mt-0" aria-label={`Condition for ${dataset.originalFilename || dataset.id}`} placeholder="e.g. treated" list={conditionListId} value={designRow.conditionName} onChange={event => updateMultiSampleRow(dataset.id, 'conditionName', event.target.value)} />
                            </label>
                            {showExtraSampleFields && <>
                            <label className="text-xs text-textMuted">
                              <span className="sm:sr-only">Donor code (optional)</span>
                              <input className="input mt-1 w-full sm:mt-0" aria-label={`Donor code for ${dataset.originalFilename || dataset.id}`} value={designRow.donorCode} onChange={event => updateMultiSampleRow(dataset.id, 'donorCode', event.target.value)} />
                            </label>
                            <label className="text-xs text-textMuted">
                              <span className="sm:sr-only">Batch (optional)</span>
                              <input className="input mt-1 w-full sm:mt-0" aria-label={`Batch for ${dataset.originalFilename || dataset.id}`} value={designRow.batch} onChange={event => updateMultiSampleRow(dataset.id, 'batch', event.target.value)} />
                            </label>
                            </>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

              {multiSampleMode && (
                <div className="mt-3 rounded border border-primary/20 bg-primary/5 px-3 py-3 text-xs text-textMuted" role="status">
                  <p className="font-bold text-text">Samples and conditions</p>
                  <p className="mt-1">
                    {multiSampleRows.length} selected sample{multiSampleRows.length === 1 ? '' : 's'} across {multiSampleConditionCounts.size} condition{multiSampleConditionCounts.size === 1 ? '' : 's'}.
                  </p>
                  {duplicateMultiSampleFiles.map(names => (
                    <p key={names.join('|')} className="mt-2 text-danger">
                      These files have identical contents: {names.join(', ')}. Keep one selected so the sample is not counted twice.
                    </p>
                  ))}
                  {multiSampleRows.length === 0 && (
                    <p className="mt-2">Upload one .h5 file per sample. Each file then appears in the Input files list, where you name it and choose its condition.</p>
                  )}
                  {multiSampleRows.length > 0 && !multiSampleDesignValid && duplicateMultiSampleFiles.length === 0 && (
                    <p className="mt-2 text-textMuted" role="status">
                      {multiSampleNextStep(multiSampleRows, { max: MAX_MULTI_SAMPLE_INPUTS })}
                    </p>
                  )}
                  {multiSampleDesignValid && [...multiSampleConditionCounts.values()].some(count => count < 2) && (
                    <p className="mt-2 text-amber-800 dark:text-amber-200">
                      This can run, but comparing conditions needs at least two samples (for example, two donors) in each condition.
                    </p>
                  )}
                  {multiSampleDesignValid && [...multiSampleConditionCounts.values()].every(count => count >= 2) && (
                    <p className="mt-2 text-success">
                      Each condition has at least two samples, so conditions can be compared across samples.
                    </p>
                  )}
                </div>
              )}
              {spatialMode && activeDataset && !activeDatasetReady && (
                <div className="mt-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-3 text-xs text-textMuted" role="status">
                  <p className="font-bold text-text">
                    {activeDataset.validationStatus === 'invalid'
                      ? 'This Visium ZIP cannot be started until its contents are corrected.'
                      : 'This Visium ZIP is still being checked. Refresh input files before starting the run.'}
                  </p>
                  <p className="mt-2">Required files under one Space Ranger output directory:</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {CLASSIC_VISIUM_REQUIRED_FILES.map((file) => <li key={file}>{file}</li>)}
                  </ul>
                  {datasetValidationMessages(activeDataset).map((message) => (
                    <p key={message} className="mt-2 text-danger">{safeMessage(message)}</p>
                  ))}
                </div>
              )}
            {inputReady && (
              <button type="button" className="btn btn-primary text-sm" onClick={() => selectApproach('guided')}>
                Continue step by step
              </button>
            )}
          </div>

          <div role="tabpanel" id={`${approachId}-automatic-panel`} aria-labelledby={`${approachId}-automatic-tab`}
            hidden={analysisApproach !== 'automatic'} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-all text-sm">{inputReady ? <>Input · {inputLabel}</> : 'Select valid input files in Import data.'}</span>
              <button type="button" className="btn btn-secondary text-sm" onClick={() => selectApproach('import')}>Choose files</button>
            </div>
            <div className="rounded border border-border bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
                <div>
                  <h4 className="font-semibold text-text">Pipeline settings <InfoTip label="Pipeline defaults">{pipelineDefaultsSummary(spatialMode)}</InfoTip></h4>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" className="btn btn-secondary text-xs" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(open => !open)}>
                    {settingsOpen ? 'Hide settings' : 'Change settings'}
                  </button>
                  {/* After the toggle, so Hide settings never moves when the first setting changes. */}
                  {changedSettingCount === 0
                    ? <span className="text-xs text-textMuted">Using default settings</span>
                    : <button type="button" className="btn btn-secondary text-xs" onClick={() => setParams({ ...modeDefaults })}>
                      {`Reset ${changedSettingCount} change${changedSettingCount === 1 ? '' : 's'}`}
                    </button>}
                </div>
              </div>
              {settingsOpen && <SeuratPipelineSettings params={params} setParams={setParams} controls={SEURAT_NUMERIC_CONTROLS} problems={settingProblems} multiSample={multiSampleMode || severalSections} spatial={spatialMode} />}
              <div className="border-t border-border p-4 sm:p-5">
              {targetSelector}
              <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                onClick={() => launchPipeline()}
                disabled={!canLaunch}
                className="btn btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-50"
              >
                {jobStatus.launching ? <Loader2 size={16} className="animate-spin" /> : <Zap size={16} />}
                Run pipeline
              </button>
              {!spatialMode && (
                <>
                  <button type="button" className="btn btn-secondary text-sm" disabled={!inputReady || settingProblemCount > 0}
                    onClick={() => downloadSeuratScript(fullParams, multiSampleMode ? selectedMultiDatasets : [activeDataset], multiSampleMode ? multiSampleRows : [])}>
                    Export pipeline (.R)
                  </button>
                  <InfoTip label="About R export" align="right">Includes the current settings and sample labels for QC through UMAP. Supply your original .h5 files when running the script. Later interactive edits are excluded.</InfoTip>
                </>
              )}
              {spatialMode && previewSpatial}
              </div>
              {settingProblemCount > 0 && (
                <p className="mt-2 text-sm text-danger">{settingProblemCount === 1 ? 'One setting needs' : `${settingProblemCount} settings need`} fixing before this can run. {settingsOpen
                  ? <button type="button" className="font-medium underline" onClick={() => {
                    const field = document.querySelector('.pipeline-settings [aria-invalid="true"]');
                    const folded = field?.closest('details');
                    if (folded) folded.open = true;
                    field?.focus();
                    field?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                  }}>Go to the first one</button>
                  : 'Open Change settings to see which.'}</p>
              )}
              {runInFlight && (
                <p className="mt-2 text-xs text-textMuted">A run is already {job.status === 'queued' ? 'waiting' : 'running'}. Start another once it finishes.</p>
              )}
              </div>
            </div>
          </div>

          <div role="tabpanel" id={`${approachId}-guided-panel`} aria-labelledby={`${approachId}-guided-tab`}
            hidden={analysisApproach !== 'guided'} className="space-y-4">
            {analysisApproach === 'guided' && inputReady && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-border px-4 py-3">
                <div className="min-w-0">
                  <p className="text-xs text-textMuted">Start from input files <InfoTip label="About QC preview"> {spatialMode ? 'Review spot distributions for each section before choosing filters.' : 'Calculate QC metrics without filtering cells or genes. Open the result to choose thresholds before normalization.'}</InfoTip></p>
                  <p className="mt-1 break-all font-semibold text-text">{inputLabel}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {targetSelector}
                  <button type="button" className="btn btn-secondary text-sm" onClick={() => selectApproach('import')}>Change files</button>
                  {spatialMode ? previewSpatial : <button type="button" onClick={() => launchPipeline({ preview: true })} disabled={!canPreview}
                    className={`btn ${guidedReady ? 'btn-secondary' : 'btn-primary'} text-sm disabled:opacity-50`}>{guidedReady ? 'Preview QC again' : 'Preview QC first'}</button>}
                </div>
              </div>
            )}
            {(guidedReady || !inputReady) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-border bg-background/40 px-4 py-3">
              <div className="min-w-0">
                <p className="text-xs text-textMuted">Dataset to inspect</p>
                <p className="mt-1 break-words font-semibold text-text">{selectedObject?.displayName || selectedObject?.name || 'No dataset selected'}</p>
                {!guidedReady && <p className="mt-1 text-sm text-textMuted">{projectHasDatasets ? 'Open a saved dataset or select files in Import data.'
                    : 'This project has no datasets yet.'}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                {!guidedReady && !projectHasDatasets && canWriteProject && onAddDataset
                  ? <button type="button" onClick={onAddDataset} className="btn btn-primary text-sm">Add dataset</button>
                  : <button type="button" onClick={() => setActiveTab?.('workspace')} className="btn btn-secondary text-sm">
                    {guidedReady ? 'Change dataset' : 'Choose a dataset'}
                  </button>}
              </div>
            </div>
            )}
            {guidedReady && (
            <ol className="divide-y divide-border rounded border border-border bg-background/40">
              {[
                ['inspect', 'Inspect', 'Check the input data and metadata.'],
                ['qc', 'Quality control', 'Review distributions and choose cell filters.'],
                ['normalize', 'Normalize', 'Choose a method and variable genes.'],
                ['pca', 'PCA', 'Review principal components and choose how many to use.'],
                ['cluster', 'Cluster', 'Compare groups and adjust resolution.'],
                ['umap', 'UMAP', 'Review the cell embedding; color it by sample to check for batch effects.'],
                ['integrate', 'Integration (if needed)', 'If cells separate by sample, correct with Harmony, then re-run Cluster and UMAP.'],
              ].map(([route, title, description], index, steps) => {
                const done = route !== 'inspect' && Boolean(pipelineState?.[route]);
                // The first core step not yet run is the one to do next.
                const nextRoute = steps.find(([r]) => r !== 'inspect' && r !== 'integrate' && !pipelineState?.[r])?.[0];
                const isNext = Boolean(pipelineState) && route === nextRoute;
                return (
                <li key={route} className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="flex min-w-0 flex-1 items-baseline gap-3">
                    <span className="pipeline-step-number" aria-hidden="true">{index + 1}.</span>
                    <h4 className="font-semibold text-text">{title} <InfoTip label={`About ${title}`}>{description}</InfoTip></h4>
                    {done && <span className="text-xs font-medium text-success">Done</span>}
                    {isNext && <span className="text-xs font-medium text-primary">Next</span>}
                  </div>
                  <button type="button" onClick={() => openGuidedStep(route)}
                    className={`btn ${isNext ? 'btn-primary' : 'btn-secondary'} text-sm`} aria-label={`Open ${title}`}>Open</button>
                </li>
                );
              })}
            </ol>
            )}
          </div>

          {hasRunActivity && <div ref={runRegionRef} className="grid grid-cols-1 gap-4 lg:grid-cols-2 scroll-mt-4" aria-label="Pipeline run">
            <div className="rounded border border-border bg-background/40 p-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h4 className="font-bold text-text">Run status</h4>
                {job?.id && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {canWriteProject && ['queued', 'running'].includes(job.status) && (
                      <button type="button" onClick={cancelRun} disabled={jobStatus.canceling} className="btn btn-secondary inline-flex items-center gap-2 px-3 py-1.5 text-xs">
                        {jobStatus.canceling ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}
                        Cancel run
                      </button>
                    )}
                    <button onClick={() => refreshJob(job.id)} disabled={jobStatus.refreshing} className="btn btn-secondary inline-flex items-center gap-2 px-3 py-1.5 text-xs">
                      {jobStatus.refreshing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                      Refresh run
                    </button>
                  </div>
                )}
              </div>
              {jobStatus.error && <div className="mb-3 rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger" role="alert">{safeMessage(jobStatus.error)}</div>}
              {!job ? (
                <p className="text-sm text-textMuted">No {spatialMode ? 'spatial Seurat' : multiSampleMode ? 'multi-condition Seurat' : 'Seurat'} preprocessing run has been launched from this panel yet.</p>
              ) : (
                <div className="space-y-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-text">{qcPreviewRun ? (spatialMode ? 'Spatial QC preview' : 'QC preview (no filtering)') : spatialMode ? 'Spatial Seurat preprocessing' : multiSampleMode ? 'Multi-condition Seurat preparation' : 'Seurat preprocessing'}</span>
                    <StatusPill label={displayRunStatus(job.status)} tone={job.status === 'completed' ? 'green' : job.status === 'failed' ? 'amber' : 'blue'} />
                  </div>
                  <div className="text-xs text-textMuted">Created: {formatDate(job.createdAt)}</div>
                  {['queued', 'running'].includes(job.status) && <QueuedComputeNote createdAt={job.createdAt} job={job} projectId={activeProjectId} onMoved={() => refreshJob(job.id)} />}
                  <div className="grid grid-cols-1 gap-2 text-xs">
                    <div>{runInput.label}: <span className="text-text">{runInput.value}</span></div>
                    {/* A run from an uploaded file has no earlier analysis; the line above names the file. */}
                    {inputObject && !isRawInput(inputObject) && (
                      <div>Input analysis: <span className="text-text">{inputObject.displayName || inputObject.name || 'Selected analysis'}</span></div>
                    )}
                    <div>Result: <span className="text-text">{resultObject?.displayName || resultObject?.name || (resultObjectId ? 'Dataset is ready' : runEnded ? 'None' : 'Preparing dataset')}</span></div>
                  </div>
                  {job.error?.message && (
                    <div className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-danger">
                      {runFailureMessage(job.error)}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="rounded border border-border bg-background/40 p-4">
              <h4 className="mb-3 flex items-center gap-2 font-bold text-text">Continue this analysis</h4>
              {safeSummary ? (
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {summaryDisplayEntries(safeSummary, spatialMode).slice(0, 6).map(([key, label, value]) => (
                    <div key={key} className="rounded border border-border bg-surface p-2">
                      <div className="font-medium text-textMuted">{label}</div>
                      <div className="mt-1 truncate text-text">{value}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-textMuted">{runEnded ? 'This run ended without a result. Run the pipeline again to get one.' : 'A summary will appear here when the analysis run finishes.'}</p>
              )}
              {qcLossWarning(safeSummary, spatialMode) && (
                <p role="status" className="mt-3 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200">
                  {qcLossWarning(safeSummary, spatialMode)}
                </p>
              )}
              {/* While the run is still working there is nothing to continue with yet. */}
              {spatialMode && qcPreviewRun && safeSummary && !runEnded ? (
                <SpatialQcPreview summary={safeSummary} onReview={() => {
                  setSettingsOpen(true);
                  selectApproach('automatic');
                  document.getElementById(`${approachId}-automatic-tab`)?.scrollIntoView?.({ block: 'start' });
                }} />
              ) : (resultObjectId || runEnded || loadJob?.id) ? (<>
              <div className="mt-3 space-y-2 text-xs text-textMuted">
                <p>Result: <span className="text-text">{resultObject?.displayName || resultObject?.name || (resultObjectId ? 'Dataset is ready' : runEnded ? 'None' : 'Not available yet')}</span></p>
                <p>Saved version: <span className="text-text">{checkpointArtifact ? (loadCompleted ? 'Open in your workspace' : 'Available') : runEnded ? 'None, the run did not finish' : 'Not available yet'}</span></p>
                {resultObjectId && resultObject?.liveState !== 'attached' && (
                  <p>Open this saved version in your private analysis workspace before continuing with downstream analysis.</p>
                )}
                {multiSampleMode && resultObjectId && (
                  <p>The conditions you entered are saved with each cell. Compare conditions in Study design.</p>
                )}
                {loadJob?.id && !loadCompleted && (
                  <p>Opening saved version: <span className="text-text">{displayRunStatus(loadJob.status)}</span></p>
                )}
              </div>
              {(loadStatus.error || loadJobErrorMessage) && (
                <div className="mt-3 rounded border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                  {safeMessage(loadStatus.error || loadJobErrorMessage)}
                </div>
              )}
              {warnings.length > 0 && (
                <div className="mt-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700">
                  {warnings.map((warning, index) => <div key={`${warning}-${index}`}>{safeMessage(warning)}</div>)}
                </div>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                {/* Once the saved version is open, the button has nothing left to do. */}
                {!loadCompleted && (
                  <button
                    onClick={loadCheckpoint}
                    disabled={!resultObjectId || loadStatus.launching || loadStatus.refreshing}
                    className="btn btn-secondary inline-flex items-center gap-2 text-sm disabled:opacity-50"
                  >
                    {loadStatus.launching || loadStatus.refreshing ? <Loader2 size={16} className="animate-spin" /> : <Archive size={16} />}
                    Open saved version
                  </button>
                )}
                {loadJob?.id && loadJob.status !== 'completed' && (
                  <button
                    onClick={() => refreshLoadJob(loadJob.id)}
                    disabled={loadStatus.refreshing}
                    className="btn btn-secondary inline-flex items-center gap-2 text-sm disabled:opacity-50"
                  >
                    {loadStatus.refreshing ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                    Refresh
                  </button>
                )}
                {qcPreviewRun ? (
                  // A QC preview has no clusters yet: the next step is choosing thresholds.
                  <button
                    onClick={inspectPipelineResult}
                    disabled={!canContinueToDeg}
                    className="btn btn-primary text-sm disabled:opacity-50"
                  >Review QC distributions</button>
                ) : (
                  <>
                    <button
                      onClick={inspectPipelineResult}
                      disabled={!canContinueToDeg}
                      className="btn btn-secondary text-sm disabled:opacity-50"
                    >Inspect this result step by step</button>
                    <button
                      onClick={continueToDeg}
                      disabled={!canContinueToDeg}
                      className="btn btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-50"
                    >
                      Continue to marker analysis
                    </button>
                  </>
                )}
                {multiSampleMode && (
                  <button
                    onClick={continueToStudyDesign}
                    disabled={!canContinueToDeg}
                    className="btn btn-secondary inline-flex items-center gap-2 text-sm disabled:opacity-50"
                  >
                    Compare conditions
                  </button>
                )}
                {!loadCompleted && (
                  <button onClick={() => setActiveTab('history')} className="btn btn-secondary text-sm">
                    Open Runs & Results
                  </button>
                )}
              </div>
              {!canContinueToDeg && (
                <p className="mt-2 text-xs text-textMuted">
                  {!resultObjectId
                    ? 'These open once the run has saved its result.'
                    : loadJob?.id && loadJob.status !== 'completed'
                      ? 'These open once the saved version has finished opening.'
                      : 'Click Open saved version first; these steps work on the opened result.'}
                </p>
              )}
              </>) : (
                <div className="mt-4">
                  <button onClick={() => setActiveTab('history')} className="btn btn-secondary text-sm">
                    Open Runs & Results
                  </button>
                </div>
              )}
            </div>

            <details className="rounded border border-border bg-background/40 p-4 lg:col-span-2">
              <summary className="cursor-pointer font-semibold text-textMuted hover:text-text">Run notes</summary>
              {logs.length === 0 ? (
                <p className="text-sm text-textMuted">Run notes will appear when compute begins.</p>
              ) : (
                <div className="mt-3 max-h-44 space-y-2 overflow-y-auto custom-scrollbar">
                  {logs.map((entry, index) => (
                    <div key={`${entry?.ts || index}-${index}`} className="rounded border border-border bg-surface p-2 text-xs">
                      <div className="font-mono text-textMuted">{formatDate(entry?.ts)} / {entry?.level || 'info'}</div>
                      <div className="mt-1 text-textMuted">{researcherRunNote(entry)}</div>
                    </div>
                  ))}
                </div>
              )}
            </details>
          </div>}
        </div>
      )}
    </section>
  );
}
