import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  FileText,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react';
import { useTabParams } from '../hooks/useTabParams';
import { availableAssays, readWhileBusy, useObjectInfo } from '../hooks/useObjectInfo';
import { hasAttachedLiveRObject } from '../liveRState';
import { publicErrorMessage } from '../publicError';
import PageHeader from '../components/PageHeader';
import ChangedSinceRun from '../components/ChangedSinceRun';
import useProjectAnalysisJob from '../hooks/useProjectAnalysisJob';
import { useSlurmTarget } from '../hooks/useSlurmTarget';
import RunTargetSelect from '../components/RunTargetSelect';
import { enrichmentRunProgress } from './enrichmentRunProgress';

// Cluster ids are numbers; "0" alone reads as a count.

// Counts read like the rest of the app (11,413 rather than 11413).
function formatCount(value) {
  return Number.isFinite(Number(value)) && value !== null ? Number(value).toLocaleString() : 'NA';
}
function groupName(value) {
  if (value === null || value === undefined || value === '') return 'Not reported';
  return /^\d+$/.test(String(value)) ? `Cluster ${value}` : String(value);
}
import { EmptyNotice, JobLogs, Metric, StatusBadge, displayRunStatus, formatDate, runStatusTone } from '../components/analysisRunDisplay';
import { missingAnalysisHelp } from '../runtime/analysisAvailability';

const ENRICHMENT_JOB_TYPE = 'enrichment.gsea.v1';
const JOB_WRITE_ROLES = new Set(['owner', 'admin', 'analyst']);
const SAFE_TARGET_GROUP_RE = /^[A-Za-z0-9 ._+()-]+$/;

const DEFAULT_PARAMS = {
  groupBy: 'seurat_clusters',
  assay: 'RNA',
  targetGroup: '',
  species: '',
  geneSetCollection: 'GO_BP',
  minGeneSetSize: 15,
  maxGeneSetSize: 500,
  adjustedPValueCutoff: 0.05,
  topPathways: 15,
  maxCellsPerIdent: 10000,
  randomSeed: 1,
};

function clampNumber(value, min, max, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function allowedValue(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function isSafeTargetGroup(value) {
  const label = String(value ?? '').trim();
  return label.length >= 1
    && label.length <= 80
    && SAFE_TARGET_GROUP_RE.test(label)
    && label !== '.'
    && label !== '..'
    && !/^(?:www\.|(?:https?|file):)/i.test(label);
}

function buildEnrichmentParams(params) {
  const minGeneSetSize = Math.trunc(clampNumber(params.minGeneSetSize, 10, 200, 15));
  const maxGeneSetSize = Math.trunc(clampNumber(params.maxGeneSetSize, 50, 2000, 500));
  return {
    groupBy: allowedValue(params.groupBy, ['seurat_clusters', 'ident'], 'seurat_clusters'),
    assay: allowedValue(params.assay, ENRICHMENT_ASSAYS, 'RNA'),
    targetGroup: String(params.targetGroup ?? '').trim().slice(0, 80),
    species: allowedValue(params.species, ['human', 'mouse'], ''),
    geneSetCollection: 'GO_BP',
    minGeneSetSize,
    maxGeneSetSize: Math.max(minGeneSetSize, maxGeneSetSize),
    adjustedPValueCutoff: clampNumber(params.adjustedPValueCutoff, 0.000001, 1, 0.05),
    topPathways: Math.trunc(clampNumber(params.topPathways, 5, 25, 15)),
    maxCellsPerIdent: Math.trunc(clampNumber(params.maxCellsPerIdent, 10, 100000, 10000)),
    randomSeed: Math.trunc(clampNumber(params.randomSeed, 0, 2147483647, 1)),
  };
}

function redactUnsafeText(value) {
  return String(value || '')
    .replace(/[A-Za-z]:[\\/][^\s'")]+/g, '[redacted path]')
    .replace(/\/__private_vault__\/[^\s'")]+/g, '[redacted path]')
    .replace(/\bvault\/[^\s'")]+/gi, '[redacted storage]')
    .replace(/\bstorage_?(uri|key)\b/gi, '[redacted storage field]')
    .replace(/\bclaim_?token\b/gi, '[redacted worker field]')
    .replace(/\bstate_?key\b/gi, '[redacted state field]')
    .replace(/\buser-\d+:obj-[A-Za-z0-9_-]+/g, '[redacted state]');
}

function formatNumber(value, digits = 3) {
  if (value === null || value === undefined || value === '') return 'NA';
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  if (number !== 0 && Math.abs(number) < 0.001) return number.toExponential(2);
  return Number.isInteger(number) ? String(number) : number.toFixed(digits);
}

function formatPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 'NA';
  const fraction = number > 1 ? number / 100 : number;
  return `${(fraction * 100).toFixed(1)}%`;
}

function PathwayTable({ pathways }) {
  const rows = Array.isArray(pathways) ? pathways : [];
  if (!rows.length) {
    return <EmptyNotice title="No pathways returned">The analysis did not return any pathway rows for this comparison.</EmptyNotice>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[780px] text-left text-xs">
        <thead className="bg-background text-xs font-medium text-textMuted">
          <tr>
            <th className="p-3">Pathway</th>
            <th className="p-3">Direction in target</th>
            <th className="p-3">Enrichment score (NES)</th>
            <th className="p-3">Adjusted p-value</th>
            <th className="p-3">Set size</th>
            <th className="p-3">ID</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/40 bg-surface/70">
          {rows.map((pathway, index) => (
            <tr key={`${pathway.id || pathway.name || 'pathway'}-${index}`}>
              <td className="max-w-md p-3 font-bold text-text">{pathway.name || 'Unnamed pathway'}</td>
              <td className="p-3 text-textMuted">{
                pathway.direction === 'positive'
                  ? 'higher in target'
                  : pathway.direction === 'negative'
                    ? 'lower in target'
                    : pathway.direction === 'neutral' ? 'no clear direction' : 'NA'
              }</td>
              <td className="p-3 font-mono text-textMuted">{formatNumber(pathway.normalizedEnrichmentScore)}</td>
              <td className="p-3 font-mono text-textMuted">{formatNumber(pathway.adjustedPValue)}</td>
              <td className="p-3 font-mono text-textMuted">{formatNumber(pathway.setSize, 0)}</td>
              <td className="p-3 font-mono text-textMuted">{pathway.id || 'NA'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ENRICHMENT_ASSAYS = ['RNA', 'SCT', 'Spatial'];

export default function PathwayEnrichment({
  callApi,
  datasetInfo,
  currentWs,
  userEmail,
  userId,
  objectId,
  rSessionId,
  sessionReady,
  setActiveTab,
  computeStatus,
  unsavedLiveChanges = false,
}) {
  const [params, setParam] = useTabParams('enrichment', userEmail, objectId, DEFAULT_PARAMS);
  const [targetGroups, setTargetGroups] = useState([]);
  // Offer only the assays the open analysis has (a Visium result has Spatial, not RNA).
  const objectInfo = useObjectInfo({ callApi, enabled: !!(sessionReady && datasetInfo), objectKey: objectId });
  const objectAssays = useMemo(() => availableAssays(objectInfo, ENRICHMENT_ASSAYS), [objectInfo]);
  useEffect(() => {
    if (objectAssays.length && !objectAssays.includes(params.assay)) setParam('assay', objectAssays[0]);
  }, [objectAssays, params.assay, setParam]);
  // Until the saved choice catches up, run on the assay the select shows.
  const safeParams = useMemo(() => buildEnrichmentParams(
    objectAssays.length && !objectAssays.includes(params.assay) ? { ...params, assay: objectAssays[0] } : params
  ), [objectAssays, params]);
  const [targetGroupsLoading, setTargetGroupsLoading] = useState(false);
  const [targetGroupsChecked, setTargetGroupsChecked] = useState(false);

  const activeProjectId = datasetInfo?.projectId || currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  const selectedObjectId = objectId || datasetInfo?.id || currentWs?.selectedObjectIds?.[0] || null;
  const {
    job, logs, artifacts, loading, refreshing, canceling, error, setError, lastRefreshedAt,
    terminal, refreshJobState, submitJob, cancelJob: cancelActiveJob,
  } = useProjectAnalysisJob({ jobType: ENRICHMENT_JOB_TYPE, activeProjectId, selectedObjectId, versions: currentWs?.objects });
  const runActive = Boolean(job?.id && !terminal);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!runActive) return undefined;
    const id = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [runActive]);
  const runProgress = enrichmentRunProgress(job, clock);
  const activeProject = (currentWs?.projects || []).find(project => project.id === activeProjectId) || null;
  const isDbBackedObject = typeof selectedObjectId === 'string' && /^ao_[0-9a-f]+$/i.test(selectedObjectId);
  const liveObjectAttached = hasAttachedLiveRObject(datasetInfo);
  const canWriteProject = JOB_WRITE_ROLES.has(activeProject?.role);
  const ownsPrivateLiveObject = !datasetInfo?.ownerUserId
    || Number(datasetInfo.ownerUserId) === Number(userId);
  const computeReady = computeStatus?.status !== 'unavailable';
  // A missing or stale worker capability report must not be treated as proof
  // that the approved enrichment package profile is installed.
  // A run sent to the Slurm cluster uses the cluster's R installation instead.
  const slurmTarget = useSlurmTarget(activeProjectId);
  const [runTarget, setRunTarget] = useState('local');
  const executionTarget = slurmTarget && runTarget === 'slurm' ? 'slurm' : 'local';
  const localEnrichmentReady = computeStatus?.capabilities?.pathwayEnrichment === true;
  const enrichmentAvailable = localEnrichmentReady || executionTarget === 'slurm';
  // The API also limits analysts to cancelling only their own jobs. Until the
  // job projection carries an explicit capability, expose cancellation only to
  // roles that can cancel every project job rather than offering a dead action.
  const canCancelJob = activeProject?.role === 'owner' || activeProject?.role === 'admin';
  const targetGroupIsValid = isSafeTargetGroup(params.targetGroup);
  const targetGroupIsAvailable = params.groupBy !== 'seurat_clusters'
    || targetGroups.includes(String(params.targetGroup || '').trim());
  const geneSetSizesAreValid = safeParams.minGeneSetSize < safeParams.maxGeneSetSize;
  const canLaunch = Boolean(
    userEmail
      && activeProjectId
      && isDbBackedObject
      && canWriteProject
      && sessionReady
      && liveObjectAttached
      && ownsPrivateLiveObject
      && !unsavedLiveChanges
      && enrichmentAvailable
      && targetGroupIsValid
      && targetGroupIsAvailable
      && safeParams.species
      && geneSetSizesAreValid
      && !loading
      && !runActive
  );
  const noClusters = params.groupBy === 'seurat_clusters' && !targetGroupsLoading && targetGroupsChecked && targetGroups.length === 0;
  // Say which choices are still missing next to the disabled Start button.
  const missingChoices = [
    !(targetGroupIsValid && targetGroupIsAvailable) && 'a cluster',
    !safeParams.species && 'a species',
  ].filter(Boolean);
  const summaryArtifact = artifacts.find(artifact => artifact.artifactType === 'enrichment_summary') || null;
  const resultsArtifact = artifacts.find(artifact => artifact.artifactType === 'enrichment_results') || null;
  const summary = summaryArtifact?.metadata?.summary || null;
  const warnings = Array.isArray(summary?.warnings)
    ? summary.warnings
    : Array.isArray(summary?.mappingWarnings) ? summary.mappingWarnings : [];
  const visibleLogs = logs.length ? logs : (Array.isArray(job?.logs) ? job.logs : []);
  const resolvedParams = {
    ...safeParams,
    ...(job?.parameters && typeof job.parameters === 'object' ? job.parameters : {}),
    ...(summaryArtifact?.metadata?.resolvedParams
      && typeof summaryArtifact.metadata.resolvedParams === 'object'
      ? summaryArtifact.metadata.resolvedParams
      : {}),
  };

  useEffect(() => {
    let canceled = false;
    setTargetGroups([]);
    setTargetGroupsLoading(false);
    setTargetGroupsChecked(false);
    if (!callApi || !sessionReady || !liveObjectAttached
        || !datasetInfo || params.groupBy !== 'seurat_clusters') {
      return () => { canceled = true; };
    }
    setTargetGroupsLoading(true);
    readWhileBusy(callApi, '/meta-values?column=seurat_clusters', () => !canceled)
      .then(response => {
        if (canceled) return;
        // An answer, even "no such column", means the clusters were looked for.
        setTargetGroupsChecked(true);
        if (response?.error || !Array.isArray(response?.values)) return;
        const values = response.values
          .map(row => String(row?.value ?? '').trim())
          .filter(isSafeTargetGroup)
          .slice(0, 100);
        setTargetGroups([...new Set(values)]);
      })
      .catch(() => {
        if (!canceled) setTargetGroups([]);
      })
      .finally(() => { if (!canceled) setTargetGroupsLoading(false); });
    return () => { canceled = true; };
  }, [callApi, datasetInfo, liveObjectAttached, params.groupBy, rSessionId, sessionReady]);

  const launchJob = useCallback(async () => {
    setError(null);
    if (!userEmail) return setError('Sign in before starting pathway enrichment.');
    if (!activeProjectId) return setError('Select a project before starting pathway enrichment.');
    if (!selectedObjectId || !isDbBackedObject) {
      return setError('Select a dataset before starting pathway enrichment.');
    }
    if (!canWriteProject) return setError('Your project role can view results but cannot start analysis jobs.');
    if (!ownsPrivateLiveObject) {
      return setError('This analysis belongs to another member. Create a branch from its saved version in your private analysis workspace before starting pathway enrichment.');
    }
    if (!sessionReady || !liveObjectAttached) {
      return setError('Open this dataset in your private analysis workspace before starting pathway enrichment.');
    }
    if (!enrichmentAvailable) {
      return setError(missingAnalysisHelp(computeStatus, 'pathwayEnrichment').detail);
    }
    if (unsavedLiveChanges) {
      return setError('Your latest steps are still saving. Try again once the bar at the top says All changes saved.');
    }
    if (!safeParams.species) return setError('Choose whether the data are human or mouse.');
    if (!targetGroupIsValid) {
      return setError('Enter a valid cluster or identity label using letters, numbers, spaces, or . _ + ( ) -.');
    }
    if (!targetGroupIsAvailable) {
      return setError('Choose a cluster available in the saved checkpoint.');
    }
    if (!geneSetSizesAreValid) {
      return setError('The smallest gene set must be smaller than the largest gene set.');
    }

    const api = window.electronAPI || {};
    if (!api.createEnrichmentGseaJob && !api.createProjectJob) {
      return setError('Pathway enrichment is temporarily unavailable.');
    }

    await submitJob(async () => {
      const created = api.createEnrichmentGseaJob
        ? await api.createEnrichmentGseaJob(activeProjectId, selectedObjectId, safeParams, { executionTarget })
        : await api.createProjectJob(activeProjectId, {
          jobType: ENRICHMENT_JOB_TYPE,
          analysisObjectId: selectedObjectId,
          parameters: safeParams,
          ...(executionTarget === 'slurm' ? { executionTarget } : {}),
        });
      return created;
    });
    return undefined;
  }, [
    activeProjectId,
    canWriteProject,
    computeStatus,
    geneSetSizesAreValid,
    enrichmentAvailable,
    executionTarget,
    isDbBackedObject,
    liveObjectAttached,
    ownsPrivateLiveObject,
    safeParams,
    selectedObjectId,
    setError,
    submitJob,
    sessionReady,
    targetGroupIsValid,
    targetGroupIsAvailable,
    unsavedLiveChanges,
    userEmail,
  ]);

  const cancelJob = useCallback(async () => {
    if (canCancelJob) await cancelActiveJob();
  }, [canCancelJob, cancelActiveJob]);

  if (!datasetInfo) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-8 text-center">
        <div className="max-w-sm">
          <FileText size={48} className="mx-auto mb-4 text-slate-400 opacity-50" />
          <h2 className="mb-2 text-xl font-bold text-text">No dataset selected</h2>
          <p className="text-sm text-textMuted">Select a saved, clustered analysis before running pathway enrichment.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="mx-auto flex max-w-6xl flex-col gap-4">
        <PageHeader title="Pathway enrichment" description={<>
          Find biological processes whose genes are unusually high or low in one cluster compared with all other cells.
        </>} actions={<div className="flex flex-col items-end gap-1.5"><div className="flex flex-wrap justify-end gap-2">
            <button onClick={launchJob} disabled={!canLaunch} aria-describedby={!loading && missingChoices.length ? 'enrichment-start-requirements' : undefined} className="btn btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-50">
              {loading || runActive ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
              {runActive ? 'Running…' : 'Run pathway enrichment'}
            </button>
            {job?.id && !terminal && (
              <button onClick={() => refreshJobState(job.id)} disabled={refreshing} className="btn btn-secondary inline-flex items-center gap-2 text-sm">
                {refreshing ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                Refresh
              </button>
            )}
            </div>
            {runActive && <p className="max-w-[18rem] text-right text-xs text-textMuted">A run is in progress. Wait for it to finish or cancel it to start another.</p>}
            {!loading && !runActive && enrichmentAvailable && missingChoices.length > 0 && <p id="enrichment-start-requirements" className="max-w-[18rem] text-right text-xs text-textMuted">Choose {missingChoices.join(' and ')} to start.</p>}
        </div>} />

        {isDbBackedObject && ownsPrivateLiveObject && unsavedLiveChanges && (
          <p role="status" className="rounded-lg border border-border bg-surface p-3 text-sm text-textMuted">Saving your latest steps. Runs use the saved analysis, so start this run once the bar at the top says All changes saved.</p>
        )}

        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger">
            <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Pathway analysis unavailable</div>
            <p className="mt-1 text-sm">{publicErrorMessage(error, 'This analysis needs attention. Review the settings and try again.')}</p>
          </div>
        )}

        {!isDbBackedObject && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Select a dataset before starting pathway enrichment.
          </div>
        )}

        {isDbBackedObject && !canWriteProject && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Your project role is read-only. You can inspect saved pathway results, but only an owner, administrator, or analyst can start a new analysis.
          </div>
        )}

        {isDbBackedObject && canWriteProject && !ownsPrivateLiveObject && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            This analysis belongs to another member. Use Runs &amp; Results to create a branch from its saved version in your own private analysis workspace.
            <button onClick={() => setActiveTab?.('history')} className="btn btn-secondary ml-3 text-xs">Open Runs &amp; Results</button>
          </div>
        )}

        {isDbBackedObject && canWriteProject && ownsPrivateLiveObject && (!sessionReady || !liveObjectAttached) && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            This dataset is not open in your private analysis workspace yet. {datasetInfo?.source === 'pbmc3k_demo' && datasetInfo?.metadata?.curatedDemo !== true ? 'Return to the workspace to reload the built-in PBMC demo.' : 'Open Runs & Results to open its saved version.'}
            <button onClick={() => setActiveTab?.(datasetInfo?.source === 'pbmc3k_demo' && datasetInfo?.metadata?.curatedDemo !== true ? 'workspace' : 'history')} className="btn btn-secondary ml-3 text-xs">
              {datasetInfo?.source === 'pbmc3k_demo' && datasetInfo?.metadata?.curatedDemo !== true ? 'Open workspace' : 'Open Runs & Results'}
            </button>
          </div>
        )}

        {isDbBackedObject && canWriteProject && sessionReady && liveObjectAttached && ownsPrivateLiveObject && !computeReady && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Analyses cannot run right now. You can still start this one; it waits in line and begins when the server or your computer is back.
          </div>
        )}

        {isDbBackedObject && !enrichmentAvailable && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200" role="alert">
            <p className="font-bold">{computeStatus?.capabilities?.pathwayEnrichment === false
              ? missingAnalysisHelp(computeStatus, 'pathwayEnrichment').title
              : 'Pathway enrichment is not available yet.'}</p>
            <p className="mt-1">{computeStatus?.capabilities?.pathwayEnrichment === false
              ? missingAnalysisHelp(computeStatus, 'pathwayEnrichment').detail
              : `${computeStatus?.where === 'runner' ? 'Your connected computer' : 'The analysis server'} has not reported whether it can run this yet. Try again in a minute.`}{slurmTarget ? ' You can also run it on the Slurm cluster (Run on, below).' : ''}</p>
            {computeStatus?.capabilities?.pathwayEnrichment === false && missingAnalysisHelp(computeStatus, 'pathwayEnrichment').command && <code className="mt-2 inline-block whitespace-nowrap rounded bg-background px-1.5 py-0.5 text-xs text-text">{missingAnalysisHelp(computeStatus, 'pathwayEnrichment').command}</code>}
          </div>
        )}

        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Compare groups of</span>
              <select value={params.groupBy} onChange={event => setParam('groupBy', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text">
                <option value="seurat_clusters">Clusters</option>
                <option value="ident">Current labels</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">{params.groupBy === 'seurat_clusters' ? 'Cluster to test' : 'Group to test'}</span>
              {params.groupBy === 'seurat_clusters' ? (
                <select value={params.targetGroup} onChange={event => setParam('targetGroup', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" disabled={targetGroupsLoading || targetGroups.length === 0}>
                  <option value="">{targetGroupsLoading ? 'Loading clusters…' : targetGroups.length ? 'Choose cluster' : 'No clusters available'}</option>
                  {targetGroups.map(group => <option value={group} key={group}>{group}</option>)}
                </select>
              ) : (
                <input value={params.targetGroup} onChange={event => setParam('targetGroup', event.target.value)} maxLength={80} placeholder="For example: 0 or CD8 T cells" className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
              )}
              {params.groupBy === 'seurat_clusters' && !targetGroupsLoading && targetGroups.length === 0 && (
                <span className="mt-1.5 block text-xs text-amber-900 dark:text-amber-200">This dataset has no clusters yet. Cluster the cells first, or compare current labels.</span>
              )}
            </label>
            <label className="block" title="Needed because human and mouse genes use different reference databases.">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Species</span>
              <select value={params.species} onChange={event => setParam('species', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text">
                <option value="">Choose species</option>
                <option value="human">Human</option>
                <option value="mouse">Mouse</option>
              </select>
            </label>
          </div>
          <details className="mt-4 rounded-lg border border-border bg-background/30 p-4">
            <summary className="cursor-pointer text-sm font-bold text-text">Advanced options</summary>
            <p className="mt-2 text-xs text-textMuted">Genes are ranked by how much higher they are in the chosen group, then tested against Gene Ontology biological processes (GSEA).</p>
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Expression values (assay)</span>
              <select value={params.assay} onChange={event => setParam('assay', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text">
                {(objectAssays.length ? objectAssays : ['RNA', 'SCT']).map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Smallest gene set</span>
              <input type="number" min="10" max="200" value={params.minGeneSetSize} onChange={event => setParam('minGeneSetSize', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Largest gene set</span>
              <input type="number" min="50" max="2000" value={params.maxGeneSetSize} onChange={event => setParam('maxGeneSetSize', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Adjusted p-value cutoff</span>
              <input type="number" min="0.000001" max="1" step="0.01" value={params.adjustedPValueCutoff} onChange={event => setParam('adjustedPValueCutoff', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Pathways shown</span>
              <input type="number" min="5" max="25" value={params.topPathways} onChange={event => setParam('topPathways', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Maximum cells per group</span>
              <input type="number" min="10" max="100000" value={params.maxCellsPerIdent} onChange={event => setParam('maxCellsPerIdent', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Random seed</span>
              <input type="number" min="0" max="2147483647" value={params.randomSeed} onChange={event => setParam('randomSeed', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            </div>
            <p className="mt-3 text-xs text-textMuted">The cell limit controls sampling. The random seed makes sampling repeatable.</p>
          </details>
          {slurmTarget && (
            <div className="mt-4 max-w-xs">
              <RunTargetSelect slurmTarget={slurmTarget} value={runTarget} onChange={setRunTarget} />
            </div>
          )}
          {!geneSetSizesAreValid && (
            <p role="alert" className="mt-3 text-sm text-danger">
              The smallest gene set must be smaller than the largest gene set.
            </p>
          )}
        </section>

        {job && job.status !== 'completed' && (
        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-lg font-bold text-text">Run status</h3>
            </div>
            <div className="flex items-center gap-2">
              {job?.status && <StatusBadge tone={runStatusTone(job.status)}>{displayRunStatus(job.status)}</StatusBadge>}
              {job?.id && !terminal && canCancelJob && (
                <button
                  onClick={cancelJob}
                  disabled={canceling}
                  className="btn btn-secondary inline-flex items-center gap-1.5 text-xs disabled:opacity-50"
                >
                  {canceling ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}
                  Cancel run
                </button>
              )}
            </div>
          </div>
          {(
            <div className="space-y-4">
              {runProgress && (
                <div role="status" className="rounded-lg border border-border bg-surface p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2 font-medium text-text">
                    <Loader2 size={14} className="animate-spin" />
                    {runProgress.stage}
                    {runProgress.elapsed && <span className="font-normal text-textMuted">· {runProgress.elapsed}</span>}
                  </div>
                  <p className="mt-1 text-textMuted">{runProgress.detail} This page updates by itself, so you can leave it and come back.</p>
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 text-sm md:grid-cols-2">
                <div><div className="text-xs font-medium text-textMuted">Outcome</div><div className="mt-1 text-text">{displayRunStatus(job.status)}</div></div>
                <div><div className="text-xs font-medium text-textMuted">Last refreshed</div><div className="mt-1 text-text">{formatDate(lastRefreshedAt)}</div></div>
              </div>
              {job.error?.message && <div className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{publicErrorMessage(job.error, 'This analysis needs attention. Review the settings and try again.')}</div>}
              <JobLogs logs={visibleLogs} />
            </div>
          )}
        </section>
        )}

        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-lg font-bold text-text">Results</h3>
              {summary && <p className="mt-1 text-sm text-textMuted">The leading pathways. The full table is in Runs &amp; Results.</p>}
            </div>
          </div>

          {summary && <ChangedSinceRun versions={currentWs?.objects || []} resultVersionId={job?.analysisObjectId} currentVersionId={selectedObjectId} />}
          {summary ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <Metric label="Genes mapped" value={`${formatCount(summary.mappedGeneCount)} / ${formatCount(summary.inputGeneCount)}`} detail={formatPercent(summary.mappingRate)} />
                <Metric label="Pathways tested" value={formatCount(summary.testedPathwayCount)} detail="GO Biological Process" />
                <Metric label="Significant pathways" value={formatCount(summary.significantPathwayCount ?? 0)} detail={`Adjusted p ≤ ${formatNumber(resolvedParams.adjustedPValueCutoff)}`} />
                <Metric label="Group tested" value={groupName(summary.comparison?.targetGroup ?? resolvedParams.targetGroup)} detail={`versus ${summary.comparison?.reference && summary.comparison.reference !== 'rest' ? groupName(summary.comparison.reference) : 'all other cells'}`} />
              </div>

              {warnings.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
                  <div className="mb-2 font-bold">Gene mapping notes</div>
                  <ul className="list-disc space-y-1 pl-5">
                    {warnings.map((warning, index) => <li key={index}>{redactUnsafeText(warning)}</li>)}
                  </ul>
                </div>
              )}

              <div>
                <h4 className="mb-3 text-sm font-bold text-text">Top ranked pathways</h4>
                <p className="mb-3 text-xs text-textMuted">
                  The enrichment score shows whether a pathway&apos;s genes gather toward the higher or lower end of the gene ranking. The adjusted p-value accounts for testing many pathways at once.
                </p>
                <PathwayTable pathways={summary.topPathways} />
              </div>

              <p className="text-xs text-textMuted">
                Enrichment means a pathway&apos;s genes are unusually high or low in this group compared with the rest. It does not show that the pathway is active or causes the cell state.
                {summary.packageVersions?.r && summary.packageVersions?.seurat && ` Made with R ${summary.packageVersions.r} and Seurat ${summary.packageVersions.seurat}.`}
              </p>
            </div>
          ) : job?.status === 'completed' ? (
            <EmptyNotice title="Pathway analysis completed without a summary">Review the run notes. If the private result table completed, its authorized export is available in Runs &amp; Results.</EmptyNotice>
          ) : runActive ? (
            <EmptyNotice title="Run in progress">The leading pathways appear here when the run finishes.</EmptyNotice>
          ) : !enrichmentAvailable ? (
            <EmptyNotice title="No pathways yet">Pathway enrichment is not set up where your analyses run. The note above says what is missing.</EmptyNotice>
          ) : noClusters ? (
            <EmptyNotice title="No clusters in this version">Pathway enrichment compares one cluster with the rest. Run Cluster first, then come back.</EmptyNotice>
          ) : (
            <EmptyNotice title="No pathways yet">Choose a cluster and species above, then press Run pathway enrichment.</EmptyNotice>
          )}

          {resultsArtifact && (
            <p className="mt-4 text-sm text-textMuted">
              The full pathway table can be downloaded from{' '}
              <button type="button" className="underline" onClick={() => setActiveTab?.('history')}>Runs &amp; Results</button>.
            </p>
          )}
        </section>

      </div>
    </div>
  );
}
