import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  FileText,
  Loader2,
  MessageSquare,
  Play,
  RefreshCw,
} from 'lucide-react';
import { useTabParams } from '../hooks/useTabParams';
import { hasAttachedLiveRObject } from '../liveRState';
import { isTransientComputeBusy, publicErrorMessage } from '../publicError';
import PageHeader from '../components/PageHeader';
import RunTargetSelect from '../components/RunTargetSelect';
import { useSlurmTarget } from '../hooks/useSlurmTarget';
import ChangedSinceRun from '../components/ChangedSinceRun';
import useProjectAnalysisJob from '../hooks/useProjectAnalysisJob';
import { changesSince } from '../versionHistory';
import { EmptyNotice, JobLogs, Metric, StatusBadge, displayRunStatus, formatDate, runStatusTone } from '../components/analysisRunDisplay';
import { missingAnalysisHelp } from '../runtime/analysisAvailability';

const CELLCHAT_JOB_TYPE = 'cellchat.infer.v1';
const JOB_WRITE_ROLES = new Set(['owner', 'admin', 'analyst']);
const MAX_VISIBLE_GROUPS = 50;
const MAX_VISIBLE_ROWS = 100;
const OPAQUE_GROUP_RE = /^Group ([1-9]\d*)$/;

const GROUP_BY_OPTIONS = [
  ['seurat_clusters', 'Clusters'],
  ['ident', 'Current labels'],
];
const SPECIES_OPTIONS = [
  ['human', 'Human'],
  ['mouse', 'Mouse'],
];
const DATABASE_CATEGORY_OPTIONS = [
  ['all', 'All kinds'],
  ['secreted_signaling', 'Secreted signals'],
  ['ecm_receptor', 'Signals through the surrounding tissue (ECM–receptor)'],
  ['cell_cell_contact', 'Direct cell–cell contact'],
];
const ANALYSIS_INTENT_OPTIONS = [
  ['single_context', 'One biological context only'],
];

const DEFAULT_PARAMS = {
  groupBy: 'seurat_clusters',
  assay: 'RNA',
  species: '',
  databaseCategory: 'all',
  // Only one scope exists; it is recorded with each run so results say what
  // they cover.
  analysisIntent: 'single_context',
  minCellsPerGroup: 10,
  maxCellsPerGroup: 5000,
  maxTotalCells: 10000,
  pValueCutoff: 0.05,
  topInteractions: 25,
  topPathways: 15,
  randomSeed: 1,
};

function allowedValue(value, options, fallback = '') {
  return options.some(([candidate]) => candidate === value) ? value : fallback;
}

function clampNumber(value, min, max, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function clampInteger(value, min, max, fallback) {
  return Math.trunc(clampNumber(value, min, max, fallback));
}

function buildCellChatParams(params) {
  const minCellsPerGroup = clampInteger(params.minCellsPerGroup, 5, 200, 10);
  const maxCellsPerGroup = Math.max(
    minCellsPerGroup,
    clampInteger(params.maxCellsPerGroup, 100, 10000, 5000)
  );
  const maxTotalCells = Math.max(
    minCellsPerGroup * 2,
    clampInteger(params.maxTotalCells, 1000, 10000, 10000)
  );
  return {
    groupBy: allowedValue(params.groupBy, GROUP_BY_OPTIONS, DEFAULT_PARAMS.groupBy),
    assay: 'RNA',
    species: allowedValue(params.species, SPECIES_OPTIONS),
    databaseCategory: allowedValue(params.databaseCategory, DATABASE_CATEGORY_OPTIONS, DEFAULT_PARAMS.databaseCategory),
    analysisIntent: allowedValue(params.analysisIntent, ANALYSIS_INTENT_OPTIONS, 'single_context'),
    minCellsPerGroup,
    maxCellsPerGroup,
    maxTotalCells,
    pValueCutoff: clampNumber(params.pValueCutoff, 0.000001, 0.1, 0.05),
    topInteractions: clampInteger(params.topInteractions, 5, 100, 25),
    topPathways: clampInteger(params.topPathways, 5, 100, 15),
    randomSeed: clampInteger(params.randomSeed, 0, 2147483647, 1),
  };
}

function cellChatReasonMessage(code) {
  const messages = {
    CELLCHAT_PACKAGES_UNAVAILABLE: 'Cell communication is not available on this analysis server: the CellChat R package is not installed. Whoever runs the server can install it.',
    CELLCHAT_GROUPING_UNAVAILABLE: 'Cell communication needs clusters or labels. Run clustering first, or choose Current labels.',
    CELLCHAT_GROUP_COUNT_INVALID: 'Cell communication needs between 2 and 32 groups with cells in them.',
    CELLCHAT_MIN_GROUP_CELLS: 'At least two groups must meet the minimum cell threshold. Lower Minimum cells per group under Advanced options, or choose other groups.',
    CELLCHAT_ASSAY_UNAVAILABLE: 'Cell communication needs RNA measurements, and this dataset has none.',
    CELLCHAT_NORMALIZED_DATA_REQUIRED: 'Normalize the data first, then try again.',
    CELLCHAT_DATABASE_OVERLAP_LOW: 'Too few of the known signaling genes were found in this dataset. Check that the species is right.',
    CELLCHAT_INPUT_INVALID: 'The analysis could not be set up from this dataset. Check the groups and species.',
  };
  return messages[code] || null;
}

function redactUnsafeText(value) {
  return String(value || '')
    .replace(/[A-Za-z]:[\\/][^\s'")]+/g, '[redacted path]')
    .replace(/(?:^|\s)\/(?:[^\s'")]+\/){1,}[^\s'")]+/g, '[redacted path]')
    .replace(/\b(?:https?|file):\/\/[^\s'")]+/gi, '[redacted URL]')
    .replace(/\bvault\/[^\s'")]+/gi, '[redacted storage]')
    .replace(/\b(?:storage_?(?:uri|key)|claim_?token|state_?key)\b/gi, '[redacted field]')
    .replace(/\buser-\d+:obj-[A-Za-z0-9_-]+/g, '[redacted state]');
}

function safeText(value, maxLength = 160) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!text) return null;
  if (/(?:[A-Za-z]:[\\/]|(?:https?|file):\/\/|\bvault\/|\bstorage_?(?:uri|key)\b|\bstate_?key\b)/i.test(text)) {
    return null;
  }
  return redactUnsafeText(text).slice(0, maxLength);
}

function safeCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null;
}

function safeStat(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Raw labels belong exclusively in the owner-local mapping. Public summary
// artifacts can render only the fixed opaque identifiers produced by Node/R.
function opaqueGroup(value) {
  const group = safeText(value, 80);
  const match = group && OPAQUE_GROUP_RE.exec(group);
  if (!match) return null;
  const index = Number(match[1]);
  return Number.isSafeInteger(index) && index <= 32 ? `Group ${index}` : null;
}

function summaryGroup(row, index) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const name = opaqueGroup(row.group);
  if (!name) return null;
  const safe = { name };
  const inputCells = safeCount(
    row.inputCells ?? row.input_cells ?? row.cellCount ?? row.cell_count ?? row.count ?? row.cells,
  );
  const analyzedCells = safeCount(row.analyzedCells ?? row.analyzed_cells);
  if (inputCells !== null) safe.inputCells = inputCells;
  if (analyzedCells !== null) safe.analyzedCells = analyzedCells;
  const reason = safeText(row.reason, 160);
  if (reason) safe.reason = reason;
  return { ...safe, key: `${name}-${index}` };
}

function summaryInteraction(row, index) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const source = opaqueGroup(row.source);
  const target = opaqueGroup(row.target);
  const ligand = safeText(row.ligand, 80);
  const receptor = safeText(row.receptor, 80);
  const interaction = safeText(row.interaction ?? row.ligandReceptor, 120)
    || (ligand && receptor ? `${ligand}–${receptor}` : null);
  if (!source || !target || !interaction) return null;
  const safe = { source, target, interaction, key: `${source}-${target}-${interaction}-${index}` };
  const pathway = safeText(row.pathway ?? row.signalingPathway, 80);
  const probability = safeStat(row.probability ?? row.communicationProbability ?? row.score);
  const pValue = safeStat(row.pValue ?? row.p_value);
  if (pathway) safe.pathway = pathway;
  if (probability !== null) safe.probability = probability;
  if (pValue !== null && pValue >= 0 && pValue <= 1) safe.pValue = pValue;
  return safe;
}

function summaryPathway(row, index) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const name = safeText(row.name ?? row.pathway ?? row.signalingPathway, 120);
  if (!name) return null;
  const safe = { name, key: `${name}-${index}` };
  const source = opaqueGroup(row.source);
  const target = opaqueGroup(row.target);
  const probability = safeStat(row.probability ?? row.communicationProbability ?? row.score);
  const pValue = safeStat(row.pValue ?? row.p_value);
  if (!source || !target) return null;
  if (source) safe.source = source;
  if (target) safe.target = target;
  if (probability !== null) safe.probability = probability;
  if (pValue !== null && pValue >= 0 && pValue <= 1) safe.pValue = pValue;
  return safe;
}

function sanitizePackageVersions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw)
    .filter(([name]) => /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/.test(name))
    .map(([name, value]) => ({ name, value: safeText(value, 64) }))
    .filter(entry => entry.value)
    .slice(0, 8);
}

function sanitizeSummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const summary = {
    groupBy: allowedValue(raw.groupBy, GROUP_BY_OPTIONS),
    assay: raw.assay === 'RNA' ? 'RNA' : '',
    species: allowedValue(raw.species, SPECIES_OPTIONS),
    databaseCategory: allowedValue(raw.databaseCategory, DATABASE_CATEGORY_OPTIONS),
    analysisIntent: allowedValue(raw.analysisIntent, ANALYSIS_INTENT_OPTIONS),
    groups: Array.isArray(raw.groups)
      ? raw.groups.map(summaryGroup).filter(Boolean).slice(0, MAX_VISIBLE_GROUPS)
      : [],
    excludedGroups: Array.isArray(raw.excludedGroups)
      ? raw.excludedGroups.map(summaryGroup).filter(Boolean).slice(0, MAX_VISIBLE_GROUPS)
      : [],
    topInteractions: Array.isArray(raw.topInteractions)
      ? raw.topInteractions.map(summaryInteraction).filter(Boolean).slice(0, MAX_VISIBLE_ROWS)
      : [],
    topPathways: Array.isArray(raw.topPathways)
      ? raw.topPathways.map(summaryPathway).filter(Boolean).slice(0, MAX_VISIBLE_ROWS)
      : [],
    packageVersions: sanitizePackageVersions(raw.packageVersions),
    warnings: Array.isArray(raw.warnings)
      ? raw.warnings.map(value => safeText(value, 240)).filter(Boolean).slice(0, 32)
      : [],
  };
  for (const name of [
    'inputCellCount', 'analyzedCellCount', 'inputGroupCount', 'analyzedGroupCount',
    'excludedGroupCount', 'candidateInteractionCount', 'retainedInteractionCount',
    'retainedPathwayCount',
  ]) {
    const value = safeCount(raw[name]);
    if (value !== null) summary[name] = value;
  }
  return summary;
}

// Raw group labels are intentionally absent from the project-visible artifact.
// This short-lived key is fetched only from the job owner's attached live R
// object and is kept in component memory; it is never persisted to a job,
// artifact, log, or tab parameter cache.
function sanitizeOwnerGroupKey(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const groupBy = allowedValue(raw.group_by ?? raw.groupBy, GROUP_BY_OPTIONS);
  if (!groupBy || !Array.isArray(raw.groups)) return null;
  const groups = [];
  for (const row of raw.groups) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const group = opaqueGroup(row.group);
    const label = safeText(row.label, 160);
    const inputCells = safeCount(row.input_cells ?? row.inputCells);
    if (group && label && inputCells !== null) {
      groups.push({ group, label, inputCells });
    }
    if (groups.length >= 32) break;
  }
  return { groupBy, groups };
}

function formatNumber(value, digits = 3) {
  if (value === null || value === undefined || value === '') return 'NA';
  const number = Number(value);
  if (!Number.isFinite(number)) return 'NA';
  if (number !== 0 && Math.abs(number) < 0.001) return number.toExponential(2);
  return Number.isInteger(number) ? number.toLocaleString() : number.toFixed(digits);
}

// CellChat's p-values come from 100 random shuffles, so 0 means below 0.01.
function formatPValue(value) {
  return Number(value) === 0 && value !== null && value !== '' ? '< 0.01' : formatNumber(value);
}

function formatCategory(value) {
  return DATABASE_CATEGORY_OPTIONS.find(([candidate]) => candidate === value)?.[1] || 'Not recorded';
}

function formatGroupBy(value) {
  return GROUP_BY_OPTIONS.find(([candidate]) => candidate === value)?.[1] || 'Not recorded';
}

// Owner-local labels shown next to the opaque group, only when the private
// mapping for this run is loaded in the owner's workspace.
function GroupCell({ group, labels }) {
  const label = group && labels?.get(group);
  if (!label) return group || 'NA';
  return <>{group}<span className="block font-normal text-textMuted">{label}</span></>;
}

function InteractionTable({ interactions, labels }) {
  if (!interactions.length) {
    return <EmptyNotice title="No signals passed the cutoff">Try a looser p-value cutoff under Advanced options.</EmptyNotice>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="bg-background text-xs font-medium text-textMuted">
          <tr>
            <th className="p-3" title="The group making the signal (ligand)">From</th>
            <th className="p-3" title="The group receiving the signal (receptor)">To</th>
            <th className="p-3" title="Ligand–receptor pair">Signal → receiver gene</th>
            <th className="p-3">Pathway</th>
            <th className="p-3" title="Communication probability">Strength</th>
            <th className="p-3">p-value</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/40 bg-surface/70">
          {interactions.map(row => (
            <tr key={row.key}>
              <td className="p-3 font-bold text-text"><GroupCell group={row.source} labels={labels} /></td>
              <td className="p-3 font-bold text-text"><GroupCell group={row.target} labels={labels} /></td>
              <td className="p-3 text-textMuted">{row.interaction}</td>
              <td className="p-3 text-textMuted">{row.pathway || 'NA'}</td>
              <td className="p-3 font-mono text-textMuted">{formatNumber(row.probability)}</td>
              <td className="p-3 font-mono text-textMuted">{formatPValue(row.pValue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PathwayTable({ pathways, labels }) {
  if (!pathways.length) {
    return <EmptyNotice title="No pathways passed the cutoff">Try a looser p-value cutoff under Advanced options.</EmptyNotice>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[680px] text-left text-xs">
        <thead className="bg-background text-xs font-medium text-textMuted">
          <tr>
            <th className="p-3">Pathway</th>
            <th className="p-3" title="The group making the signal">From</th>
            <th className="p-3" title="The group receiving the signal">To</th>
            <th className="p-3" title="Communication probability">Strength</th>
            <th className="p-3">p-value</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/40 bg-surface/70">
          {pathways.map(row => (
            <tr key={row.key}>
              <td className="p-3 font-bold text-text">{row.name}</td>
              <td className="p-3 text-textMuted"><GroupCell group={row.source} labels={labels} /></td>
              <td className="p-3 text-textMuted"><GroupCell group={row.target} labels={labels} /></td>
              <td className="p-3 font-mono text-textMuted">{formatNumber(row.probability)}</td>
              <td className="p-3 font-mono text-textMuted">{formatPValue(row.pValue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GroupList({ groups, title, emptyText, showReason = false }) {
  if (!groups.length) return <p className="text-sm text-textMuted">{emptyText}</p>;
  return (
    <div>
      <h4 className="mb-2 text-sm font-bold text-text">{title}</h4>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {groups.map(group => (
          <li key={group.key} className="rounded border border-border bg-surface/60 px-3 py-2 text-xs">
            <div className="font-bold text-text">{group.name}</div>
            {group.inputCells !== undefined && <div className="mt-1 font-mono text-textMuted">{formatNumber(group.inputCells, 0)} cells</div>}
            {group.analyzedCells !== undefined && <div className="mt-1 font-mono text-textMuted">{formatNumber(group.analyzedCells, 0)} used</div>}
            {showReason && group.reason && <div className="mt-1 text-textMuted">{group.reason}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function CellChat({
  callApi,
  datasetInfo,
  currentWs,
  userEmail,
  userId,
  objectId,
  sessionReady,
  setActiveTab,
  computeStatus,
  unsavedLiveChanges = false,
}) {
  const [params, setParam] = useTabParams('cellchat', userEmail, objectId, DEFAULT_PARAMS);
  const [ownerGroupKey, setOwnerGroupKey] = useState(null);
  const [ownerGroupKeyUnavailable, setOwnerGroupKeyUnavailable] = useState(false);

  const activeProjectId = datasetInfo?.projectId || currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  const selectedObjectId = objectId || datasetInfo?.id || currentWs?.selectedObjectIds?.[0] || null;
  const {
    job, logs, artifacts, loading, refreshing, canceling, error, setError, lastRefreshedAt,
    terminal, refreshJobState, submitJob, cancelJob: cancelActiveJob,
  } = useProjectAnalysisJob({ jobType: CELLCHAT_JOB_TYPE, activeProjectId, selectedObjectId, versions: currentWs?.objects });
  const activeProject = (currentWs?.projects || []).find(project => project.id === activeProjectId) || null;
  const isDbBackedObject = typeof selectedObjectId === 'string' && /^ao_[0-9a-f]+$/i.test(selectedObjectId);
  const liveObjectAttached = hasAttachedLiveRObject(datasetInfo);
  const canWriteProject = JOB_WRITE_ROLES.has(activeProject?.role);
  const ownsPrivateLiveObject = !datasetInfo?.ownerUserId
    || Number(datasetInfo.ownerUserId) === Number(userId);
  const computeReady = computeStatus?.status !== 'unavailable';
  // The API limits analysts to their own jobs; without a projected per-job
  // capability we only expose cancellation to project-wide privileged roles.
  const canCancelJob = activeProject?.role === 'owner' || activeProject?.role === 'admin';
  const safeParams = useMemo(() => buildCellChatParams(params), [params]);
  // Only an explicit "not installed" report blocks the run; an unknown report
  // still lets the job queue and fail with its own message.
  // A run sent to the Slurm cluster uses the cluster's R installation instead.
  const slurmTarget = useSlurmTarget(activeProjectId);
  const [runTarget, setRunTarget] = useState('local');
  const executionTarget = slurmTarget && runTarget === 'slurm' ? 'slurm' : 'local';
  const cellChatMissing = executionTarget === 'local' && computeStatus?.capabilities?.cellChat === false;
  const canLaunch = Boolean(
    !cellChatMissing
      && userEmail
      && activeProjectId
      && isDbBackedObject
      && canWriteProject
      && sessionReady
      && liveObjectAttached
      && ownsPrivateLiveObject
      && !unsavedLiveChanges
      && safeParams.groupBy
      && safeParams.species
      && safeParams.databaseCategory
      && !loading
  );
  const missingChoices = [
    !safeParams.groupBy && 'which groups to compare',
    !safeParams.species && 'a species',
    !safeParams.databaseCategory && 'the kinds of signals',
  ].filter(Boolean);
  const summaryArtifact = artifacts.find(artifact => artifact.artifactType === 'cellchat_summary') || null;
  const summary = useMemo(
    () => sanitizeSummary(summaryArtifact?.metadata?.summary),
    [summaryArtifact]
  );
  const visibleLogs = logs.length ? logs : (Array.isArray(job?.logs) ? job.logs : []);
  const resolvedParams = {
    ...safeParams,
    ...(job?.parameters && typeof job.parameters === 'object' ? job.parameters : {}),
    ...(summaryArtifact?.metadata?.resolvedParams && typeof summaryArtifact.metadata.resolvedParams === 'object'
      ? summaryArtifact.metadata.resolvedParams
      : {}),
  };
  const groupKeyGroupBy = summary?.groupBy || resolvedParams.groupBy || '';
  // Names come from the open dataset, so they fit a result from an earlier
  // version only if its groups have not changed since.
  const since = changesSince(currentWs?.objects || [], job?.analysisObjectId, selectedObjectId);
  const groupNamesFit = !since || since.sameGroups(groupKeyGroupBy);
  const ownerGroupLabels = ownerGroupKey?.groups?.length
    ? new Map(ownerGroupKey.groups.map(row => [row.group, row.label]))
    : null;

  useEffect(() => {
    let canceled = false;
    setOwnerGroupKey(null);
    setOwnerGroupKeyUnavailable(false);
    if (!summary || !job?.id || !groupKeyGroupBy || !groupNamesFit || !liveObjectAttached || typeof callApi !== 'function') {
      return () => { canceled = true; };
    }

    const loadOwnerGroupKey = async () => {
      try {
        let response;
        // Right after a run finishes other views reload too, and R answers one
        // request at a time: a "busy" reply is retried, not taken as no names.
        for (let attempt = 0; attempt < 6 && !canceled; attempt += 1) {
          response = await callApi(
            `/cellchat-group-map?group_by=${encodeURIComponent(groupKeyGroupBy)}`,
            {},
            { useCache: false }
          );
          if (!isTransientComputeBusy(response?.error)) break;
          await new Promise(resolve => window.setTimeout(resolve, 400 * (attempt + 1)));
        }
        if (canceled) return;
        const safeKey = response?.error ? null : sanitizeOwnerGroupKey(response);
        if (!canceled) {
          setOwnerGroupKey(safeKey);
          setOwnerGroupKeyUnavailable(!safeKey || safeKey.groups.length === 0);
        }
      } catch {
        if (!canceled) setOwnerGroupKeyUnavailable(true);
      }
    };
    loadOwnerGroupKey();
    return () => { canceled = true; };
  }, [callApi, groupKeyGroupBy, groupNamesFit, job?.id, liveObjectAttached, summary]);

  const launchJob = useCallback(async () => {
    setError(null);
    if (!userEmail) return setError('Sign in before running cell communication.');
    if (!activeProjectId) return setError('Select a project first.');
    if (!selectedObjectId || !isDbBackedObject) {
      return setError('Select a dataset first.');
    }
    if (!canWriteProject) return setError('Your project role can view results but cannot start analysis jobs.');
    if (!ownsPrivateLiveObject) {
      return setError('This analysis belongs to another member. Create a branch from its saved version before running this analysis.');
    }
    if (!sessionReady || !liveObjectAttached) {
      return setError('Open this dataset first. Runs & Results lists its saved versions.');
    }
    if (unsavedLiveChanges) {
      return setError('Your latest steps are still saving. Try again once the bar at the top says All changes saved.');
    }
    if (!safeParams.groupBy || !safeParams.species || !safeParams.databaseCategory || !safeParams.analysisIntent) {
      return setError('Choose the groups to compare, a species and the kinds of signals.');
    }

    const api = window.electronAPI || {};
    if (!api.createCellChatInferenceJob) {
      return setError('Cell communication is temporarily unavailable.');
    }
    if (typeof callApi !== 'function') {
      return setError('Cell communication is temporarily unavailable.');
    }

    await submitJob(async () => {
      const preflight = await callApi(
        `/cellchat-group-map?group_by=${encodeURIComponent(safeParams.groupBy)}&preflight=true&min_cells_per_group=${encodeURIComponent(safeParams.minCellsPerGroup)}`,
        {},
        { useCache: false }
      );
      // The group check runs on this server's R; on the cluster only its
      // package report does not apply.
      const packagesOnlyMissingHere = executionTarget === 'slurm' && preflight?.code === 'CELLCHAT_PACKAGES_UNAVAILABLE';
      if (preflight?.ready !== true && !packagesOnlyMissingHere) {
        throw Object.assign(new Error(cellChatReasonMessage(preflight?.code) || 'This dataset could not be checked for cell communication.'), {
          code: preflight?.code,
        });
      }
      const created = await api.createCellChatInferenceJob(activeProjectId, selectedObjectId, safeParams, { executionTarget });
      return created;
    });
    return undefined;
  }, [
    activeProjectId,
    callApi,
    canWriteProject,
    executionTarget,
    isDbBackedObject,
    liveObjectAttached,
    ownsPrivateLiveObject,
    safeParams,
    selectedObjectId,
    setError,
    submitJob,
    sessionReady,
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
          <p className="text-sm text-textMuted">Open a clustered dataset to look for signals between groups of cells.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="mx-auto flex max-w-6xl flex-col gap-4">
        <PageHeader title="Cell communication" icon={MessageSquare} description={<>
          Identify potential ligand–receptor signals between cell groups.
        </>} actions={<div className="flex flex-col items-end gap-1.5"><div className="flex flex-wrap justify-end gap-2">
            <button onClick={launchJob} disabled={!canLaunch} aria-describedby={!loading && missingChoices.length ? 'cellchat-start-requirements' : undefined} className="btn btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-50">
              {loading ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
              Run cell communication
            </button>
            {job?.id && !terminal && (
              <button onClick={() => refreshJobState(job.id)} disabled={refreshing} className="btn btn-secondary inline-flex items-center gap-2 text-sm">
                {refreshing ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                Refresh
              </button>
            )}
            </div>
            {!loading && missingChoices.length > 0 && <p id="cellchat-start-requirements" className="max-w-[18rem] text-right text-xs text-textMuted">
              Choose {missingChoices.length > 1 ? `${missingChoices.slice(0, -1).join(', ')} and ${missingChoices.at(-1)}` : missingChoices[0]} to start.
            </p>}
        </div>} />

        {isDbBackedObject && ownsPrivateLiveObject && unsavedLiveChanges && (
          <p role="status" className="rounded-lg border border-border bg-surface p-3 text-sm text-textMuted">Saving your latest steps. Runs use the saved analysis, so start this run once the bar at the top says All changes saved.</p>
        )}

        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger" role="alert">
            <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Cell communication could not start</div>
            <p className="mt-1 text-sm">{publicErrorMessage(error, 'This analysis needs attention. Review the settings and try again.')}</p>
          </div>
        )}

        {isDbBackedObject && cellChatMissing && !error && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200" role="alert">
            <p className="font-bold">{missingAnalysisHelp(computeStatus, 'cellChat').title}</p>
            <p className="mt-1">{missingAnalysisHelp(computeStatus, 'cellChat').detail}</p>
            {missingAnalysisHelp(computeStatus, 'cellChat').command && <code className="mt-2 inline-block whitespace-nowrap rounded bg-background px-1.5 py-0.5 text-xs text-text">{missingAnalysisHelp(computeStatus, 'cellChat').command}</code>}
          </div>
        )}

        {!isDbBackedObject && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Select a dataset before starting this analysis.
          </div>
        )}

        {isDbBackedObject && !canWriteProject && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Your project role is read-only. You can look at saved results, but only an owner, administrator or analyst can start a new run.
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

        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <h3 className="text-lg font-bold text-text">Settings</h3>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Compare groups of</span>
              <select value={safeParams.groupBy} onChange={event => setParam('groupBy', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text">
                {GROUP_BY_OPTIONS.map(([value, label]) => <option value={value} key={value} title={label}>{label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted" title="Needed because human and mouse genes use different signal databases.">Species</span>
              <select value={params.species} onChange={event => setParam('species', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text">
                <option value="">Choose species</option>
                {SPECIES_OPTIONS.map(([value, label]) => <option value={value} key={value} title={label}>{label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Kinds of signals</span>
              <select value={safeParams.databaseCategory} onChange={event => setParam('databaseCategory', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text">
                {DATABASE_CATEGORY_OPTIONS.map(([value, label]) => <option value={value} key={value} title={label}>{label}</option>)}
              </select>
            </label>
          </div>
          <p className="mt-3 text-xs text-textMuted">All cells pooled as one sample. Conditions cannot be compared.</p>
          <details className="mt-4 rounded-lg border border-border bg-background/30 p-4">
            <summary className="cursor-pointer text-sm font-bold text-text">Advanced options</summary>
            <p className="mt-2 text-xs text-textMuted">Uses the CellChat method and its ligand–receptor database on the RNA measurements.</p>
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Minimum cells per group</span>
              <input type="number" min="5" max="200" value={params.minCellsPerGroup} onChange={event => setParam('minCellsPerGroup', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Maximum cells per group</span>
              <input type="number" min="100" max="10000" value={params.maxCellsPerGroup} onChange={event => setParam('maxCellsPerGroup', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Maximum cells total</span>
              <input type="number" min="1000" max="10000" value={params.maxTotalCells} onChange={event => setParam('maxTotalCells', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">p-value cutoff</span>
              <input type="number" min="0.000001" max="0.1" step="0.01" value={params.pValueCutoff} onChange={event => setParam('pValueCutoff', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Interactions shown</span>
              <input type="number" min="5" max="100" value={params.topInteractions} onChange={event => setParam('topInteractions', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Pathways shown</span>
              <input type="number" min="5" max="100" value={params.topPathways} onChange={event => setParam('topPathways', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Random seed</span>
              <input type="number" min="0" max="2147483647" value={params.randomSeed} onChange={event => setParam('randomSeed', event.target.value)} className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text" />
            </label>
            </div>
            <p className="mt-3 text-xs text-textMuted">Large groups are randomly sampled down to these limits. The random seed makes that sampling repeatable.</p>
          </details>
          {slurmTarget && (
            <div className="mt-4 max-w-xs">
              <RunTargetSelect slurmTarget={slurmTarget} value={runTarget} onChange={setRunTarget} />
            </div>
          )}
        </section>

        {job && job.status !== 'completed' && (
        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-text">Run status</h3>
            {!terminal && <span className="text-xs text-textMuted">Checked {formatDate(lastRefreshedAt)}</span>}
            <div className="flex items-center gap-2">
              <StatusBadge tone={runStatusTone(job.status)}>{displayRunStatus(job.status)}</StatusBadge>
              {job.id && !terminal && canCancelJob && (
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
          <div className="space-y-4">
            {job.error?.message && <div className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{publicErrorMessage(job.error, 'This analysis needs attention. Review the settings and try again.')}</div>}
            <JobLogs logs={visibleLogs} />
          </div>
        </section>
        )}

        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <h3 className="mb-1 text-lg font-bold text-text">Results</h3>
          <p className="mb-4 text-sm text-textMuted">
            Predicted ligand–receptor interactions suggest possible signals. They do not prove that cells communicated.
          </p>

          {summary && <ChangedSinceRun versions={currentWs?.objects || []} resultVersionId={job?.analysisObjectId} currentVersionId={selectedObjectId} />}
          {summary ? (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
                <Metric label="Cells used" value={`${formatNumber(summary.analyzedCellCount, 0)} / ${formatNumber(summary.inputCellCount, 0)}`} detail={summary.analyzedCellCount < summary.inputCellCount ? 'Large groups were sampled' : 'All cells'} />
                <Metric label="Groups used" value={`${formatNumber(summary.analyzedGroupCount, 0)} / ${formatNumber(summary.inputGroupCount, 0)}`} detail={`${formatNumber(summary.excludedGroupCount, 0)} too small`} />
                {/* Both counts are after the p-value cutoff; the table may keep fewer rows (noted below). */}
                <Metric label="Signals found" value={formatNumber(summary.candidateInteractionCount, 0)} detail="Signal and receiver pairs between groups" />
                <Metric label="Pathways" value={formatNumber(summary.retainedPathwayCount, 0)} detail="With at least one signal found" />
              </div>

              <p className="text-xs text-textMuted">
                {formatGroupBy(summary.groupBy || resolvedParams.groupBy)} · {(summary.species || resolvedParams.species || 'species not recorded')} · {formatCategory(summary.databaseCategory || resolvedParams.databaseCategory)}
              </p>

              {summary.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
                  <div className="mb-2 font-bold">Notes from this run</div>
                  <ul className="list-disc space-y-1 pl-5">
                    {summary.warnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}
                  </ul>
                </div>
              )}

              <div>
                <h4 className="mb-2 text-sm font-bold text-text">Strongest signals</h4>
                <InteractionTable interactions={summary.topInteractions} labels={ownerGroupLabels} />
                <p className="mt-2 text-xs text-textMuted">
                  Strength compares signals within this run. Large groups were sampled down, so it does not reflect how many cells each group has.
                  {!ownerGroupLabels && ownerGroupKeyUnavailable && ' Group names appear here while the dataset is open; they are not saved with the shared result.'}
                </p>
              </div>

              <div>
                <h4 className="mb-2 text-sm font-bold text-text">Strongest pathways</h4>
                <PathwayTable pathways={summary.topPathways} labels={ownerGroupLabels} />
              </div>

              <details className="rounded-lg border border-border bg-background/30 p-4 text-sm">
                <summary className="cursor-pointer font-bold text-text">Groups used</summary>
                {ownerGroupKey?.groups?.length > 0 && (
                  <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {ownerGroupKey.groups.map(row => (
                      <li key={row.group} className="rounded border border-border/70 bg-background/30 px-3 py-2 text-xs">
                        <span className="font-mono font-bold text-text">{row.group}</span>
                        <span className="mx-2 text-textMuted">→</span>
                        <span className="font-bold text-text">{row.label}</span>
                        <span className="ml-2 font-mono text-textMuted">({formatNumber(row.inputCells, 0)} cells)</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 text-xs text-textMuted">Group names are shown only while your dataset is open; they are not saved with the shared result. If the labels changed after this run, run it again.</p>
                <div className="mt-4 grid grid-cols-1 gap-6 xl:grid-cols-2">
                  <GroupList groups={summary.groups} title="Included" emptyText="No groups were recorded." />
                  <GroupList groups={summary.excludedGroups} title="Left out (too few cells)" emptyText="No groups were left out." showReason />
                </div>
              </details>

              <p className="text-xs text-textMuted">The full table of signals can be downloaded from Runs &amp; Results.</p>
            </div>
          ) : job?.status === 'completed' ? (
            <EmptyNotice title="The run finished without results">Check Runs &amp; Results for details.</EmptyNotice>
          ) : job?.id && !terminal ? (
            null
          ) : (
            <EmptyNotice title="No results yet">Results appear here after you run cell communication.</EmptyNotice>
          )}
        </section>
      </div>
    </div>
  );
}
