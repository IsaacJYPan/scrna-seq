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
import { publicErrorMessage } from '../publicError';
import { availableAssays, categoricalColumns, useObjectInfo } from '../hooks/useObjectInfo';
import RunTargetSelect from '../components/RunTargetSelect';
import { useSlurmTarget } from '../hooks/useSlurmTarget';
import PageHeader from '../components/PageHeader';
import useProjectAnalysisJob from '../hooks/useProjectAnalysisJob';
import ClusterAnnotationPanel from '../components/ClusterAnnotationPanel';
import { EmptyNotice, JobLogs, StatusBadge, displayRunStatus, formatDate } from '../components/analysisRunDisplay';

const DEG_JOB_TYPE = 'deg.find_markers.v1';
const JOB_WRITE_ROLES = new Set(['owner', 'admin', 'analyst']);

const DEFAULT_PARAMS = {
  groupBy: 'seurat_clusters',
  assay: 'RNA',
  onlyPositive: true,
  minPct: 0.1,
  logfcThreshold: 0.25,
  maxCellsPerIdent: '',
  randomSeed: '',
  topMarkersPerCluster: 10,
};

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function optionalIntOrNull(value, min, max) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function asAllowed(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function buildDegParams(params) {
  return {
    // Clusters, current identities, or any categorical metadata column.
    groupBy: typeof params.groupBy === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(params.groupBy) ? params.groupBy : 'seurat_clusters',
    assay: asAllowed(params.assay, DEG_ASSAYS, 'RNA'),
    onlyPositive: params.onlyPositive !== false,
    minPct: clampNumber(params.minPct, 0, 1, 0.1),
    logfcThreshold: clampNumber(params.logfcThreshold, 0, 10, 0.25),
    testUse: 'wilcox',
    maxCellsPerIdent: optionalIntOrNull(params.maxCellsPerIdent, 1, 100000),
    randomSeed: optionalIntOrNull(params.randomSeed, 0, 2147483647),
    topMarkersPerCluster: Math.trunc(clampNumber(params.topMarkersPerCluster, 5, 50, 10)),
  };
}

function formatNumber(value) {
  if (value === null || value === undefined || value === '') return 'NA';
  if (typeof value === 'number') {
    if (Math.abs(value) > 0 && Math.abs(value) < 0.001) return value.toExponential(2);
    return Number.isInteger(value) ? String(value) : value.toFixed(3);
  }
  return String(value);
}

function statusTone(status) {
  if (status === 'completed') return 'green';
  if (status === 'failed' || status === 'canceled') return 'rose';
  if (status === 'running') return 'blue';
  return 'amber';
}

function SummaryMetric({ label, value, detail }) {
  return (
    <div className="rounded border border-border bg-surface/70 p-4">
      <div className="text-2xl font-semibold text-text">{value}</div>
      <div className="mt-1 text-xs font-medium text-textMuted">{label}</div>
      {detail && <div className="mt-2 text-xs text-textMuted">{detail}</div>}
    </div>
  );
}

function percent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 'NA';
  return `${Math.round(number * 100)}%`;
}

const ALL_GROUPS = Symbol('all groups');

// One group at a time, so the table stays short; "All groups" shows them all.
function TopMarkersTable({ markers }) {
  const rows = Array.isArray(markers) ? markers : [];
  const groups = [...new Set(rows.map(marker => String(marker.group ?? 'NA')))];
  const [shown, setShown] = useState(null);
  const active = shown === ALL_GROUPS ? null : (shown !== null && groups.includes(shown) ? shown : (groups.length > 1 ? groups[0] : null));
  if (!rows.length) {
    return (
      <EmptyNotice title="No top genes saved">
        This run did not save a preview of its top genes. The full table is in Runs &amp; Results.
      </EmptyNotice>
    );
  }
  const visible = active === null ? rows : rows.filter(marker => String(marker.group ?? 'NA') === active);
  const pill = (value, label) => (
    <button
      key={label}
      type="button"
      aria-pressed={active === value}
      onClick={() => setShown(value === null ? ALL_GROUPS : value)}
      className={`rounded border px-2.5 py-1 text-xs ${active === value ? 'border-primary bg-primary/10 text-text' : 'border-border text-textMuted hover:text-text'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3">
      {groups.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Group shown">
          {groups.map(group => pill(group, group))}
          {pill(null, 'All groups')}
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[620px] text-left text-xs">
          <thead className="bg-background text-xs font-medium text-textMuted">
            <tr>
              {active === null && <th className="p-3">Group</th>}
              <th className="p-3">Gene</th>
              <th className="p-3" title="Average log2 fold change: how much higher the gene is in the group than in all other cells. 1 means twice as high.">Fold change (log2)</th>
              <th className="p-3" title="pct.1: share of cells in the group with any expression of the gene.">Cells in group</th>
              <th className="p-3" title="pct.2: share of all other cells with any expression of the gene.">Other cells</th>
              <th className="p-3" title="p-value adjusted for testing many genes (Bonferroni).">Adjusted p-value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40 bg-surface/70">
            {visible.map((marker, index) => (
              <tr key={`${marker.group || 'group'}-${marker.gene || 'gene'}-${index}`}>
                {active === null && <td className="p-3 font-mono text-textMuted">{marker.group || 'NA'}</td>}
                <td className="p-3 font-bold text-text">{marker.gene || 'NA'}</td>
                <td className="p-3 font-mono text-textMuted">{formatNumber(marker.avgLog2FC)}</td>
                <td className="p-3 font-mono text-textMuted">{percent(marker.pct1)}</td>
                <td className="p-3 font-mono text-textMuted">{percent(marker.pct2)}</td>
                <td className="p-3 font-mono text-textMuted">{formatNumber(marker.pValAdj)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const DEG_ASSAYS = ['RNA', 'SCT', 'Spatial'];

function testLabel(value) {
  const names = { wilcox: 'Wilcoxon', wilcox_limma: 'Wilcoxon', t: 't-test', MAST: 'MAST', LR: 'Logistic regression', roc: 'ROC' };
  return names[value || 'wilcox'] || value;
}

function groupByLabel(value) {
  if (!value || value === 'seurat_clusters') return 'Clusters';
  if (value === 'ident') return 'Current labels';
  return value;
}

export default function DifferentialExpression({
  callApi,
  datasetInfo,
  pipelineState,
  currentWs,
  userEmail,
  userId,
  objectId,
  sessionReady,
  setActiveTab,
  computeStatus,
  unsavedLiveChanges = false,
  onSaveCurrentAnalysis,
  checkpointSaveBusy = false,
}) {
  const [params, setParam] = useTabParams('deg', userEmail, objectId, DEFAULT_PARAMS);

  const activeProjectId = datasetInfo?.projectId || currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  const selectedObjectId = objectId || datasetInfo?.id || currentWs?.selectedObjectIds?.[0] || null;
  const {
    job, logs, artifacts, loading, refreshing, canceling, error, setError, lastRefreshedAt,
    terminal, refreshJobState, submitJob, cancelJob: cancelActiveJob,
  } = useProjectAnalysisJob({ jobType: DEG_JOB_TYPE, activeProjectId, selectedObjectId });
  const activeProject = (currentWs?.projects || []).find(project => project.id === activeProjectId) || null;
  const isDbBackedObject = typeof selectedObjectId === 'string' && /^ao_[0-9a-f]+$/i.test(selectedObjectId);
  const liveObjectAttached = datasetInfo?.liveState === 'attached';
  const canWriteProject = JOB_WRITE_ROLES.has(activeProject?.role);
  const ownsPrivateLiveObject = !datasetInfo?.ownerUserId
    || Number(datasetInfo.ownerUserId) === Number(userId);
  const computeReady = !computeStatus?.status || computeStatus.status === 'ready';
  const canCancelJob = activeProject?.role === 'owner' || activeProject?.role === 'admin';
  const canLaunch = Boolean(
    userEmail
      && activeProjectId
      && selectedObjectId
      && isDbBackedObject
      && canWriteProject
      && ownsPrivateLiveObject
      && !unsavedLiveChanges
      && !loading
  );

  const slurmTarget = useSlurmTarget(activeProjectId);
  const [runTarget, setRunTarget] = useState('local');
  const executionTarget = slurmTarget && runTarget === 'slurm' ? 'slurm' : 'local';
  // Categorical metadata columns (cell types, samples, drawn tissue regions)
  // to group by, and the assays the open analysis actually has (a Visium
  // result has Spatial, not RNA).
  const objectInfo = useObjectInfo({ callApi, enabled: !!(sessionReady && datasetInfo), objectKey: objectId });
  const groupColumns = useMemo(() => categoricalColumns(objectInfo, { exclude: ['seurat_clusters'] }), [objectInfo]);
  const objectAssays = useMemo(() => availableAssays(objectInfo, DEG_ASSAYS), [objectInfo]);
  useEffect(() => {
    if (objectAssays.length && !objectAssays.includes(params.assay)) setParam('assay', objectAssays[0]);
  }, [objectAssays, params.assay, setParam]);
  // Until the saved choice catches up, run on the assay the select shows.
  const safeParams = useMemo(() => buildDegParams(
    objectAssays.length && !objectAssays.includes(params.assay) ? { ...params, assay: objectAssays[0] } : params
  ), [objectAssays, params]);
  const summaryArtifact = artifacts.find(artifact => artifact.artifactType === 'deg_summary') || null;
  const markersArtifact = artifacts.find(artifact => artifact.artifactType === 'deg_markers') || null;
  const summary = summaryArtifact?.metadata?.summary || null;
  const resolvedParams = summaryArtifact?.metadata?.resolvedParams || job?.parameters || safeParams;
  const visibleLogs = logs.length ? logs : (Array.isArray(job?.logs) ? job.logs : []);

  const launchDegJob = useCallback(async () => {
    setError(null);
    if (!userEmail) {
      setError('Sign in before starting marker analysis.');
      return;
    }
    if (!activeProjectId) {
      setError('Select a project before starting marker analysis.');
      return;
    }
    if (!selectedObjectId || !isDbBackedObject) {
      setError('Select a dataset before running marker analysis.');
      return;
    }
    if (!canWriteProject) {
      setError('Your project role can view results but cannot start analysis jobs.');
      return;
    }
    if (!ownsPrivateLiveObject) {
      setError('This analysis belongs to another member. Create a branch from its saved version in your private analysis workspace before running marker analysis.');
      return;
    }
    if (unsavedLiveChanges) {
      setError('Your latest steps are still saving. Try again once the bar at the top says All changes saved.');
      return;
    }
    const api = window.electronAPI || {};
    if (!api.createDegFindMarkersJob && !api.createProjectJob) {
      setError('Marker analysis is temporarily unavailable.');
      return;
    }

    await submitJob(async () => {
      const created = api.createDegFindMarkersJob
        ? await api.createDegFindMarkersJob(activeProjectId, selectedObjectId, safeParams, { executionTarget })
        : await api.createProjectJob(activeProjectId, {
          jobType: DEG_JOB_TYPE,
          analysisObjectId: selectedObjectId,
          parameters: safeParams,
          ...(executionTarget === 'slurm' ? { executionTarget } : {}),
        });
      return created;
    });
    return undefined;
  }, [activeProjectId, canWriteProject, executionTarget, isDbBackedObject, ownsPrivateLiveObject, safeParams, selectedObjectId, setError, submitJob, unsavedLiveChanges, userEmail]);

  const cancelDegJob = useCallback(async () => {
    if (canCancelJob) await cancelActiveJob();
  }, [canCancelJob, cancelActiveJob]);

  if (!datasetInfo) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-8 text-center">
        <div className="max-w-sm">
          <FileText size={48} className="mx-auto mb-4 text-slate-400 opacity-50" />
          <h2 className="mb-2 text-xl font-bold text-text">No dataset open</h2>
          <p className="text-sm text-textMuted">Open a dataset from Projects first.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="mx-auto flex max-w-6xl flex-col gap-4">
        <PageHeader title="Marker genes" description={<>
          Find the genes that are higher in each group of cells than in the rest.
        </>} actions={<>

            <button
              onClick={launchDegJob}
              disabled={!canLaunch}
              className="btn btn-primary inline-flex items-center gap-2 text-sm shadow-lg shadow-primary/20 disabled:opacity-50"
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
              Run marker analysis
            </button>
            {job?.id && !terminal && (
              <button
                onClick={() => refreshJobState(job.id)}
                disabled={refreshing}
                className="btn btn-secondary inline-flex items-center gap-2 text-sm"
              >
                {refreshing ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                Refresh
              </button>
            )}

        </>} />


        {isDbBackedObject && ownsPrivateLiveObject && unsavedLiveChanges && (
          <p role="status" className="rounded-lg border border-border bg-surface p-3 text-sm text-textMuted">Saving your latest steps. Runs use the saved analysis, so start this run once the bar at the top says All changes saved.</p>
        )}

        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger">
            <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Marker analysis unavailable</div>
            <p className="mt-1 text-sm">{publicErrorMessage(error, 'This analysis needs attention. Review the settings and try again.')}</p>
          </div>
        )}

        {!isDbBackedObject && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Select a dataset before running marker analysis.
          </div>
        )}

        {isDbBackedObject && !canWriteProject && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Your project role is read-only. You can inspect saved marker summaries, but only an owner, administrator, or analyst can start a new analysis.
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
            Interactive plots need this dataset open in your workspace. Marker analysis can still run from the saved version.
            <button onClick={() => setActiveTab?.(datasetInfo?.source === 'pbmc3k_demo' ? 'workspace' : 'history')} className="btn btn-secondary ml-3 text-xs">
              {datasetInfo?.source === 'pbmc3k_demo' ? 'Open workspace' : 'Open Runs & Results'}
            </button>
          </div>
        )}

        {isDbBackedObject && canWriteProject && ownsPrivateLiveObject && !computeReady && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            Compute is temporarily unavailable. You can submit this analysis now; it will wait in the durable queue until compute is available.
          </div>
        )}

        <section className="rounded-lg border border-border bg-surface/50 p-5">
          {sessionReady && liveObjectAttached && !pipelineState?.cluster && (
            <p className="mb-4 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
              Cluster the cells first, or group them by another label below.
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Compare groups of</span>
              <select
                value={params.groupBy}
                onChange={event => setParam('groupBy', event.target.value)}
                className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none"
              >
                <option value="seurat_clusters">Clusters</option>
                <option value="ident">Current labels</option>
                {[...new Set([...groupColumns, ...(params.groupBy && !['seurat_clusters', 'ident'].includes(params.groupBy) ? [params.groupBy] : [])])]
                  .filter(name => name !== 'seurat_clusters')
                  .map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-textMuted">Genes to show per group</span>
              <input
                type="number"
                min="5"
                max="50"
                step="1"
                value={params.topMarkersPerCluster}
                onChange={event => setParam('topMarkersPerCluster', event.target.value)}
                className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-3 self-end rounded border border-border bg-black/10 p-3">
              <input
                type="checkbox"
                checked={params.onlyPositive !== false}
                onChange={event => setParam('onlyPositive', event.target.checked)}
                className="h-4 w-4 rounded border-border bg-surface text-primary"
              />
              <span className="text-sm text-text">Only genes higher in the group</span>
            </label>

            <details className="md:col-span-3">
              <summary className="cursor-pointer text-xs font-medium text-textMuted hover:text-text">Advanced options</summary>
              <p className="mt-2 text-xs text-textMuted">Each group is compared with all other cells using the Wilcoxon rank-sum test.</p>
              <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-textMuted">Expression values (assay)</span>
                  <select
                    value={params.assay}
                    onChange={event => setParam('assay', event.target.value)}
                    className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none"
                  >
                    {(objectAssays.length ? objectAssays : ['RNA', 'SCT']).map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>

                <label className="block" title="min.pct: a gene is tested only if at least this share of cells in either group express it.">
                  <span className="mb-1.5 block text-xs font-medium text-textMuted">Minimum share of cells expressing the gene</span>
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    value={params.minPct}
                    onChange={event => setParam('minPct', event.target.value)}
                    className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none"
                  />
                </label>

                <label className="block" title="logfc.threshold: genes with a smaller average log2 fold change are not tested.">
                  <span className="mb-1.5 block text-xs font-medium text-textMuted">Minimum difference (log fold change)</span>
                  <input
                    type="number"
                    min="0"
                    max="10"
                    step="0.05"
                    value={params.logfcThreshold}
                    onChange={event => setParam('logfcThreshold', event.target.value)}
                    className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-textMuted">Most cells used per group</span>
                  <input
                    type="number"
                    min="1"
                    max="100000"
                    step="1"
                    value={params.maxCellsPerIdent}
                    onChange={event => setParam('maxCellsPerIdent', event.target.value)}
                    placeholder="All cells"
                    className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none placeholder:text-slate-500"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-textMuted">Random seed</span>
                  <input
                    type="number"
                    min="0"
                    max="2147483647"
                    step="1"
                    value={params.randomSeed}
                    onChange={event => setParam('randomSeed', event.target.value)}
                    placeholder="None"
                    className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none placeholder:text-slate-500"
                  />
                </label>
              </div>
            </details>
            <RunTargetSelect slurmTarget={slurmTarget} value={runTarget} onChange={setRunTarget} />
          </div>
        </section>

        {job && job.status !== 'completed' && (
        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-lg font-bold text-text">
                Run status
              </h3>
            </div>
            <div className="flex items-center gap-2">
              {job?.status && <StatusBadge tone={statusTone(job.status)}>{displayRunStatus(job.status)}</StatusBadge>}
              {job?.id && !terminal && canCancelJob && (
                <button
                  onClick={cancelDegJob}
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
              <div className="grid grid-cols-1 gap-3 text-sm md:grid-cols-2">
                <div>
                  <div className="text-xs font-medium text-textMuted">Outcome</div>
                  <div className="mt-1 text-text">{displayRunStatus(job.status)}</div>
                </div>
                <div>
                  <div className="text-xs font-medium text-textMuted">Last refreshed</div>
                  <div className="mt-1 text-text">{formatDate(lastRefreshedAt)}</div>
                </div>
              </div>

              {job.error?.message && (
                <div className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
                  {publicErrorMessage(job.error, 'This analysis needs attention. Review the settings and try again.')}
                </div>
              )}

              <JobLogs logs={visibleLogs} />
            </div>
          )}
        </section>
        )}

        <section className="rounded-lg border border-border bg-surface/50 p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-lg font-bold text-text">
                Results
              </h3>
              {summary && <p className="mt-1 text-sm text-textMuted">The top genes for each group. The full table is in Runs &amp; Results.</p>}
            </div>
          </div>

          {summary ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <SummaryMetric label="Groups" value={summary.nGroups ?? summary.groups?.length ?? 'NA'} detail={(summary.groups || []).join(', ') || 'Not reported'} />
                <SummaryMetric label="Marker genes" value={summary.nMarkersTotal ?? 'NA'} detail="Across all groups" />
                <SummaryMetric label="Grouped by" value={groupByLabel(summary.groupBy || resolvedParams.groupBy)} detail={`Expression values: ${summary.assay || resolvedParams.assay || 'RNA'}`} />
                <SummaryMetric label="Test" value={testLabel(summary.testUse || resolvedParams.testUse)} detail="Each group against all other cells" />
              </div>

              {Array.isArray(summary.markersPerGroup) && summary.markersPerGroup.length > 0 && (
                <div className="rounded border border-border bg-black/10 p-4">
                  <h4 className="mb-3 text-sm font-bold text-text">Marker genes found per group</h4>
                  <div className="flex flex-wrap gap-2">
                    {summary.markersPerGroup.map(row => (
                      <span key={row.group} className="rounded border border-border bg-surface px-3 py-1 text-xs text-textMuted">
                        <span className="font-mono text-text">{row.group}</span>: {row.n}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h4 className="mb-1 text-sm font-bold text-text">Top genes per group</h4>
                <p className="mb-3 text-xs text-textMuted">Genes that at least a quarter of the group&apos;s cells make come first, largest change first.</p>
                <TopMarkersTable markers={summary.topMarkers} />
              </div>

            </div>
          ) : job?.status === 'completed' ? (
            <EmptyNotice title="Marker analysis completed without a summary">
              Review the run notes. If the private marker table completed, its authorized export is available in Runs &amp; Results.
            </EmptyNotice>
          ) : (
            <EmptyNotice title="No marker genes yet">
              Choose what to compare above, then press Run marker analysis.
            </EmptyNotice>
          )}

          {markersArtifact && (
            <p className="mt-4 text-sm text-textMuted">
              The full marker table can be downloaded from{' '}
              <button type="button" className="underline" onClick={() => setActiveTab?.('history')}>Runs &amp; Results</button>.
            </p>
          )}
        </section>

        {pipelineState?.cluster && (
          <ClusterAnnotationPanel
            callApi={callApi}
            liveObjectAttached={liveObjectAttached && ownsPrivateLiveObject}
            markers={summary?.groupBy === 'seurat_clusters' || !summary?.groupBy ? summary?.topMarkers : null}
            unsavedLiveChanges={unsavedLiveChanges}
            onSaveCurrentAnalysis={onSaveCurrentAnalysis}
            checkpointSaveBusy={checkpointSaveBusy}
          />
        )}

      </div>
    </div>
  );
}
