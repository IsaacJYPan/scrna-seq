import { parseServerTime } from '../components/analysisRunDisplay';

// Plain-language progress for a pathway enrichment run that has not finished.
// The R step is a single call, so the stage comes from the job status and the
// time since the run was queued or started.

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

// Server times are UTC without a zone marker; Date.parse would read them as
// local time, which puts them in the future west of UTC (always "0s").
function since(value, now) {
  const at = parseServerTime(value);
  return at ? formatElapsed(now - at.getTime()) : null;
}

export function enrichmentRunProgress(job, now = Date.now()) {
  if (!job?.status || ['completed', 'failed', 'canceled'].includes(job.status)) return null;
  if (job.status === 'running') {
    const elapsed = since(job.startedAt || job.createdAt, now);
    return {
      stage: 'Running',
      detail: 'Loading the saved version, ranking genes for the chosen cluster against all other cells, and testing each pathway.',
      elapsed: elapsed ? `Running for ${elapsed}` : null,
    };
  }
  const waited = since(job.createdAt, now);
  return {
    stage: 'Waiting to start',
    detail: 'The run is queued and starts when the computer running analyses is free.',
    elapsed: waited ? `Waiting for ${waited}` : null,
  };
}
