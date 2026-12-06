import React, { useEffect, useState } from 'react';
import { parseServerTime } from './analysisRunDisplay';
import { publicErrorMessage } from '../publicError';

const POLL_MS = 5000;

// What a waiting run is waiting for, in one sentence. Shown under a run that
// is still "Waiting for compute", so it never just sits there unexplained.
export function queuedComputeMessage(computeStatus, waitedMs) {
  if (computeStatus?.where === 'runner' && computeStatus.status === 'unavailable') {
    const computer = computeStatus.runnerName ? `"${computeStatus.runnerName}"` : 'your computer';
    return `Waiting for ${computer}, which is not running analyses right now. Check its status in the desktop app (This computer… in the Cairn menu) or on the Compute page.`;
  }
  if (computeStatus?.where !== 'runner' && computeStatus?.status === 'unavailable') {
    return 'Waiting for R on the server, which is not available right now. The run starts when it is.';
  }
  if (waitedMs > 30000) {
    return computeStatus?.where === 'runner'
      ? `Waiting for ${computeStatus.runnerName ? `"${computeStatus.runnerName}"` : 'your computer'} to pick this up; it may be finishing another run.`
      : 'Waiting for a free worker; another run may be using it.';
  }
  return null;
}

// A new pipeline run waiting for an offline computer can run on the server
// instead; the server refuses runs that need data kept on that computer.
export function canOfferServerRun(computeStatus, job) {
  return Boolean(job?.runnerId && !job.analysisObjectId
    && ['seurat.pipeline.v1', 'spatial.seurat.v1'].includes(job.jobType)
    && computeStatus?.where === 'runner' && computeStatus.status === 'unavailable' && computeStatus.serverCanRun);
}

export default function QueuedComputeNote({ createdAt, job, projectId, onMoved }) {
  const [computeStatus, setComputeStatus] = useState(null);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      setNow(Date.now());
      if (typeof window.electronAPI?.getComputeRuntimeStatus !== 'function') return;
      try {
        const next = await window.electronAPI.getComputeRuntimeStatus();
        if (active) setComputeStatus(next);
      } catch { /* unknown reads as no note */ }
    };
    void refresh();
    const id = window.setInterval(refresh, POLL_MS);
    return () => { active = false; window.clearInterval(id); };
  }, []);

  const started = parseServerTime(createdAt);
  const message = queuedComputeMessage(computeStatus, started ? now - started.getTime() : 0);
  if (!message) return null;
  const offer = canOfferServerRun(computeStatus, job) && typeof window.electronAPI?.runProjectJobOnServer === 'function';
  const move = async () => {
    setMoving(true);
    setMoveError(null);
    try {
      const moved = await window.electronAPI.runProjectJobOnServer(projectId, job.id);
      onMoved?.(moved);
    } catch (error) {
      setMoveError(publicErrorMessage(error, 'The run could not move to the server.'));
    } finally {
      setMoving(false);
    }
  };
  return (
    <div className="space-y-1">
      <p className="text-xs text-textMuted" role="status">{message}</p>
      {offer && (
        <button type="button" onClick={move} disabled={moving} className="btn btn-secondary text-xs">
          {moving ? 'Moving…' : 'Run on the server instead'}
        </button>
      )}
      {moveError && <p role="alert" className="text-xs text-danger">{moveError}</p>}
    </div>
  );
}
