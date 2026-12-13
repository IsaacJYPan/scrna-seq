import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, GitMerge, Layers, Square } from 'lucide-react';
import PageHeader from './PageHeader';
import { publicErrorMessage } from '../publicError';
import { visibleInterval } from '../hooks/visibleInterval';

export const MULTI_SAMPLE_JOB_TYPE = 'seurat.multisample.v1';
const POLL_MS = 3000;
const TERMINAL = new Set(['completed', 'failed', 'canceled', 'cancelled']);

// The pipeline run's parameters, re-used with RPCA integration on. RPCA needs
// LogNormalize; the pipeline refuses it with SCTransform.
export function integrationRunParams(parameters = {}) {
  const { samples: _samples, ...rest } = parameters || {};
  return { ...rest, normalizationMethod: 'LogNormalize', integrationMethod: 'rpca' };
}

// Saved versions and other follow-on objects point back, job by job, to the
// pipeline run that made their analysis. Follow at most a few steps.
const MAX_ORIGIN_STEPS = 6;
export async function findPipelineOrigin(api, projectId, objectId) {
  let current = objectId;
  const seen = new Set();
  for (let step = 0; step < MAX_ORIGIN_STEPS && current && !seen.has(current); step += 1) {
    seen.add(current);
    const made = await api.listProjectJobs(projectId, { resultAnalysisObjectId: current, status: 'completed' });
    const job = Array.isArray(made) ? made[0] : null;
    if (!job) return null;
    if (job.jobType === MULTI_SAMPLE_JOB_TYPE) return job;
    current = job.analysisObjectId;
  }
  return null;
}

const METHOD_NAMES = { cca: 'Seurat CCA', rpca: 'Seurat RPCA', harmony: 'Harmony' };

// The integration the pipeline run behind this version already used, if any.
export function existingIntegration(parameters = {}) {
  const method = parameters?.integrationMethod;
  return method && method !== 'none' ? (METHOD_NAMES[method] || method) : null;
}

function statusLabel(status) {
  if (status === 'queued' || status === 'pending') return 'Waiting to start';
  if (status === 'running' || status === 'claimed') return 'Integrating';
  if (status === 'completed') return 'Integrated';
  if (status === 'failed') return 'Failed';
  if (status === 'canceled' || status === 'cancelled') return 'Stopped';
  return status || '';
}

// Batch integration as a recorded background job. Live integration runs in
// the shared R session where it cannot be stopped; this re-runs the
// multi-sample pipeline behind the open object with Seurat RPCA, which can be
// followed and stopped, and saves the integrated result as a new object.
export default function IntegrationJobPanel({ activeProjectId, objectId, datasetInfo, setActiveTab }) {
  const [source, setSource] = useState(null);
  const [lookup, setLookup] = useState('idle');
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');
  const key = `${activeProjectId || ''}:${objectId || ''}`;
  keyRef.current = key;

  useEffect(() => {
    let canceled = false;
    setSource(null);
    setJob(null);
    setError(null);
    const api = window.electronAPI || {};
    if (!activeProjectId || !objectId || !api.listProjectJobs) { setLookup('none'); return undefined; }
    setLookup('loading');
    (async () => {
      try {
        const origin = await findPipelineOrigin(api, activeProjectId, objectId);
        if (canceled) return;
        setSource(origin || null);
        // Integration runs start from the same raw input as the run behind
        // this object; show the latest one so a running job can be followed.
        if (origin?.analysisObjectId) {
          const runs = await api.listProjectJobs(activeProjectId, { jobType: MULTI_SAMPLE_JOB_TYPE, analysisObjectId: origin.analysisObjectId });
          if (canceled) return;
          const latestRpca = (Array.isArray(runs) ? runs : []).find(run => run?.id !== origin.id && run?.parameters?.integrationMethod === 'rpca');
          if (latestRpca) setJob(latestRpca);
        }
        setLookup(origin ? 'found' : 'none');
      } catch (requestError) {
        if (!canceled) { setError(publicErrorMessage(requestError, 'Could not check how this dataset was made.')); setLookup('none'); }
      }
    })();
    return () => { canceled = true; };
  }, [activeProjectId, objectId]);

  const refresh = useCallback(async (jobId, requestKey) => {
    const api = window.electronAPI || {};
    if (!api.getProjectJob) return;
    try {
      const next = await api.getProjectJob(activeProjectId, jobId);
      if (keyRef.current === requestKey && next) setJob(next);
    } catch (requestError) {
      if (keyRef.current === requestKey) setError(publicErrorMessage(requestError, 'The integration run could not be read.'));
    }
  }, [activeProjectId]);

  const terminal = !job || TERMINAL.has(job.status);
  useEffect(() => {
    if (!job?.id || terminal) return undefined;
    return visibleInterval(() => refresh(job.id, key), POLL_MS);
  }, [job?.id, terminal, refresh, key]);

  const start = async () => {
    const api = window.electronAPI || {};
    if (!source || !api.createMultiSampleSeuratPipelineJob) return;
    const requestKey = key;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createMultiSampleSeuratPipelineJob(activeProjectId, {
        samples: source.parameters?.samples || [],
        analysisObjectId: source.analysisObjectId,
        params: integrationRunParams(source.parameters),
        ...(source.executionTarget && source.executionTarget !== 'local' ? { executionTarget: source.executionTarget } : {}),
      });
      if (keyRef.current === requestKey) setJob(created);
    } catch (requestError) {
      if (keyRef.current === requestKey) setError(publicErrorMessage(requestError, 'Integration could not be started.'));
    } finally {
      if (keyRef.current === requestKey) setBusy(false);
    }
  };

  const stop = async () => {
    const api = window.electronAPI || {};
    if (!job?.id || !api.cancelProjectJob) return;
    const requestKey = key;
    setBusy(true);
    try {
      await api.cancelProjectJob(activeProjectId, job.id);
      await refresh(job.id, requestKey);
    } catch (requestError) {
      if (keyRef.current === requestKey) setError(publicErrorMessage(requestError, 'The integration run could not be stopped.'));
    } finally {
      if (keyRef.current === requestKey) setBusy(false);
    }
  };

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <Layers size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
          <p className="text-textMuted text-sm">Open a dataset made from several samples to integrate them.</p>
        </div>
      </div>
    );
  }

  const samples = source?.parameters?.samples || [];
  const running = job && !terminal;
  const applicable = lookup === 'found' && samples.length >= 2;
  const canStart = applicable && !running && !busy;
  const done = job?.status === 'completed';
  const already = existingIntegration(source?.parameters);
  const description = 'Line up cells from different samples so that the same cell types group together, rather than grouping by the sample they came from.';

  return (
    <div className="page-scroll flex flex-col custom-scrollbar">
      <PageHeader title="Integration" description={description} className="mb-6" actions={
        running
          ? <button type="button" onClick={stop} disabled={busy} className="btn btn-secondary flex items-center gap-2"><Square size={14} /> Stop integration</button>
          : applicable
            ? <button type="button" onClick={start} disabled={!canStart} className="btn btn-primary flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
                {busy ? <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4" /> : <GitMerge size={16} />}
                {done ? 'Run again' : already ? 'Run with Seurat RPCA' : 'Run integration'}
              </button>
            : null
      } />

      {error && (
        <div role="alert" className="card p-4 mb-5 bg-danger/10 border-danger text-danger flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" />
          <p className="text-sm whitespace-pre-wrap">{error}</p>
        </div>
      )}

      {lookup === 'loading' && <p role="status" className="text-sm text-textMuted">Checking how this dataset was made…</p>}

      {(lookup === 'none' || (lookup === 'found' && samples.length < 2)) && !error && (
        <div className="card max-w-2xl p-5 space-y-2 text-sm">
          <h3 className="font-medium text-text">Not needed for this dataset</h3>
          <p className="text-textMuted">
            {lookup === 'found'
              ? 'This dataset was made from one sample, so there is nothing to line up.'
              : 'Integration is for datasets made by combining several samples. This dataset was not made that way, so there is nothing to line up.'}
          </p>
          {lookup === 'none' && (
            <p className="text-textMuted">
              To combine samples, prepare them together on{' '}
              <button type="button" className="text-primary underline" onClick={() => setActiveTab?.('pipeline-manager')}>Pipelines</button>,
              then open the result here.
            </p>
          )}
        </div>
      )}

      {applicable && (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
          <div className="card p-5 lg:col-span-3 space-y-3 text-sm">
            {already && (
              <p className="flex items-start gap-2 text-text">
                <CheckCircle2 size={14} className="text-success mt-0.5 flex-shrink-0" />
                <span>This version is already integrated with {already}. Run integration only to compare it with Seurat RPCA.</span>
              </p>
            )}
            <h3 className="font-medium text-text">What happens</h3>
            <p className="text-textMuted">
              The samples are processed again with integration turned on (Seurat RPCA), then clustered and mapped. The result is
              saved as a new version; the one open now stays as it is.
            </p>
            <p className="text-textMuted">
              Integration changes the map and the clusters only. Comparisons between conditions still use the original counts,
              with each sample counted once.
            </p>
          </div>

          <div className="card p-5 lg:col-span-2 space-y-3 text-sm">
            <h3 className="font-medium text-text">Samples ({samples.length})</h3>
            <ul className="space-y-1 text-textMuted">{samples.map((sample, index) => (
              <li key={`${sample.datasetId}-${index}`} className="flex justify-between gap-3">
                <span className="truncate">{sample.sampleName || sample.datasetId}</span>
                <span className="text-xs">{sample.conditionName || ''}</span>
              </li>
            ))}</ul>
            {job && (
              <div className="border-t border-border pt-3" aria-live="polite">
                <p className="flex items-center gap-2 font-medium text-text">
                  {done ? <CheckCircle2 size={14} className="text-success" /> : running ? <span className="animate-spin border-2 border-primary border-t-transparent rounded-full w-3 h-3" /> : <AlertTriangle size={14} className="text-warning" />}
                  {statusLabel(job.status)}
                </p>
                {job.status === 'failed' && job.error?.message && <p className="mt-1 text-xs text-danger">{job.error.message}</p>}
                {done && (
                  <p className="mt-1 text-xs text-textMuted">
                    The integrated version is in{' '}
                    <button type="button" className="text-primary underline" onClick={() => setActiveTab?.('history')}>Runs &amp; Results</button>.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
