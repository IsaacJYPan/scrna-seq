import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, GitMerge, Layers, Square } from 'lucide-react';
import PageHeader from './PageHeader';
import { publicErrorMessage } from '../publicError';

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
        if (!canceled) { setError(publicErrorMessage(requestError, 'The run behind this object could not be found.')); setLookup('none'); }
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
    const id = window.setInterval(() => refresh(job.id, key), POLL_MS);
    return () => window.clearInterval(id);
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
          <h2 className="text-xl font-bold text-text mb-2">No Dataset Loaded</h2>
          <p className="text-textMuted text-sm">Open a saved object to integrate its samples.</p>
        </div>
      </div>
    );
  }

  const samples = source?.parameters?.samples || [];
  const running = job && !terminal;
  const canStart = lookup === 'found' && samples.length >= 2 && !running && !busy;
  const done = job?.status === 'completed';

  return (
    <div className="page-scroll flex flex-col custom-scrollbar">
      <PageHeader title="Batch Integration" description="Correct technical variation between samples with Seurat RPCA, as a background run you can follow and stop." className="mb-6" actions={
        running
          ? <button type="button" onClick={stop} disabled={busy} className="btn btn-secondary flex items-center gap-2"><Square size={14} /> Stop integration</button>
          : <button type="button" onClick={start} disabled={!canStart} className={`btn btn-primary flex items-center gap-2 ${canStart ? '' : 'opacity-40 cursor-not-allowed'}`}>
              {busy ? <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4" /> : <GitMerge size={16} />}
              {done ? 'Run integration again' : 'Run integration'}
            </button>
      } />

      {error && (
        <div role="alert" className="card p-4 mb-5 bg-danger/10 border-danger text-danger flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" />
          <p className="text-sm whitespace-pre-wrap">{error}</p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <div className="card p-5 lg:col-span-3 space-y-3 text-sm">
          <h3 className="font-medium text-text">What this does</h3>
          <p className="text-textMuted">
            Re-runs the multi-sample pipeline that made this object with Seurat RPCA integration across samples, then clusters and
            embeds the integrated data. The result is saved as a new object; this one is kept unchanged.
          </p>
          <p className="text-textMuted">
            Integration corrects the embedding used for clusters and the UMAP. Study Design pseudobulk tests use the uncorrected
            counts and each donor as the unit either way.
          </p>
          {lookup === 'loading' && <p role="status" className="text-textMuted">Finding the run behind this object…</p>}
          {lookup === 'none' && !error && (
            <p className="rounded border border-border bg-surface/60 p-3 text-textMuted">
              Integration applies to objects made by the multi-sample pipeline. Prepare the samples together on
              {' '}<button type="button" className="text-primary underline" onClick={() => setActiveTab?.('pipeline-manager')}>Pipelines</button>,
              then open the result here.
            </p>
          )}
          {lookup === 'found' && samples.length < 2 && (
            <p className="rounded border border-border bg-surface/60 p-3 text-textMuted">This object was made from one sample; there is nothing to integrate.</p>
          )}
        </div>

        <div className="card p-5 lg:col-span-2 space-y-3 text-sm">
          <h3 className="font-medium text-text">Samples</h3>
          {samples.length > 0
            ? <ul className="space-y-1 text-textMuted">{samples.map((sample, index) => (
                <li key={`${sample.datasetId}-${index}`} className="flex justify-between gap-3">
                  <span className="truncate">{sample.sampleName || sample.datasetId}</span>
                  <span className="text-xs">{sample.conditionName || ''}</span>
                </li>
              ))}</ul>
            : <p className="text-textMuted">—</p>}
          {job && (
            <div className="border-t border-border pt-3" aria-live="polite">
              <p className="flex items-center gap-2 font-medium text-text">
                {done ? <CheckCircle2 size={14} className="text-success" /> : running ? <span className="animate-spin border-2 border-primary border-t-transparent rounded-full w-3 h-3" /> : <AlertTriangle size={14} className="text-warning" />}
                {statusLabel(job.status)}
              </p>
              {job.status === 'failed' && job.error?.message && <p className="mt-1 text-xs text-danger">{job.error.message}</p>}
              {done && (
                <p className="mt-1 text-xs text-textMuted">
                  The integrated object is in{' '}
                  <button type="button" className="text-primary underline" onClick={() => setActiveTab?.('history')}>Runs &amp; Results</button>.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
