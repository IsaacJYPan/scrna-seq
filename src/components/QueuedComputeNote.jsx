import React, { useEffect, useState } from 'react';
import { parseServerTime } from './analysisRunDisplay';
import { publicErrorMessage } from '../publicError';
import { visibleInterval } from '../hooks/visibleInterval';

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
    // No worker has ever checked in, so nothing is busy: say so rather than
    // suggesting another run holds the worker.
    if (computeStatus?.where !== 'runner' && computeStatus?.status === 'unknown' && !computeStatus.updatedAt) {
      return 'Waiting for an analysis worker. None has connected to this server yet; the run starts once one does.';
    }
    return computeStatus?.where === 'runner'
      ? `Waiting for ${computeStatus.runnerName ? `"${computeStatus.runnerName}"` : 'your computer'} to pick this up; it may be finishing another run.`
      : 'Waiting for a free worker; another run may be using it.';
  }
  return null;
}

// A run keeps saying "Running" when its computer drops out, because the
// computer may come back and finish it. Say what to do if it will not.
export function runningComputeMessage(computeStatus, job) {
  if (!job?.runnerId || computeStatus?.where !== 'runner' || computeStatus.runnerId !== job.runnerId || computeStatus.status !== 'unavailable') return null;
  const computer = computeStatus.runnerName ? `"${computeStatus.runnerName}"` : 'Your computer';
  return `${computer} is offline. If it only lost its connection, this run can still finish. If it was shut down, cancel this run and start it again.`;
}

// A new pipeline run waiting for an offline computer can run on the server
// instead; the server refuses runs that need data kept on that computer.
export function canOfferServerRun(computeStatus, job) {
  return Boolean(job?.runnerId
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
    const stop = visibleInterval(refresh, POLL_MS);
    return () => { active = false; stop(); };
  }, []);

  const [moved, setMoved] = useState(false);
  const started = parseServerTime(createdAt);
  // A run that is not bound to a computer (or was just moved off one) waits
  // for the server, whatever computer new analyses go to.
  const onServer = moved || (job && !job.runnerId);
  const status = onServer && computeStatus?.where === 'runner' ? { where: 'server', status: 'ready' } : computeStatus;
  const running = job?.status === 'running';
  const message = running ? runningComputeMessage(computeStatus, job) : moved
    ? 'Moved to this server. It starts when the server is free.'
    : queuedComputeMessage(status, started ? now - started.getTime() : 0);
  if (!message) return null;
  const offer = !running && !moved && canOfferServerRun(computeStatus, job) && typeof window.electronAPI?.runProjectJobOnServer === 'function';
  const move = async () => {
    setMoving(true);
    setMoveError(null);
    try {
      const next = await window.electronAPI.runProjectJobOnServer(projectId, job.id);
      setMoved(true);
      onMoved?.(next);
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
