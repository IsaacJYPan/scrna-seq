import { useState } from 'react';
import { GitCommitHorizontal, Loader2 } from 'lucide-react';
import { formatDate } from '../../components/analysisRunDisplay';
import { describeVersion } from '../../versionHistory';
import { displayJobLabel } from './historyDisplay';

const FIRST_SHOWN = 8;

/** The selected dataset's versions, newest first, each with what it changed. */
export default function VersionList({ versions, selectedId, runs = [], onOpen, canFork, forkBusy, forkState, checkpointFor, onFork, onOpenFork }) {
  const [showAll, setShowAll] = useState(false);
  const selectedIndex = versions.findIndex((version) => version.id === selectedId);
  const shown = showAll ? versions : versions.slice(0, Math.max(FIRST_SHOWN, selectedIndex + 1));
  return (
    <div>
      <ol className="rounded-lg border border-border bg-surface/50" aria-label="Versions, newest first">
        {shown.map((version, index) => {
          const made = [...new Set(runs.filter((run) => run.analysisObjectId === version.id && run.status === 'completed')
            .map((run) => displayJobLabel(run.jobType)))];
          const selected = version.id === selectedId;
          // Saving from an earlier version starts a second line; say where it began.
          const below = versions[index + 1];
          const parent = below && below.id !== version.parentObjId ? versions.find((item) => item.id === version.parentObjId) : null;
          const checkpoint = checkpointFor?.(version.id);
          const fork = checkpoint && forkState?.artifactId === checkpoint.id ? forkState : null;
          const forking = fork?.launching || ['queued', 'running'].includes(fork?.job?.status);
          return (
            <li key={version.id} className="flex flex-wrap items-start gap-3 border-b border-border/60 p-3 last:border-b-0">
              <GitCommitHorizontal size={18} className={`mt-0.5 shrink-0 ${selected ? 'text-primary' : 'text-textMuted'}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-text">{describeVersion(version).join(' · ')}</p>
                <p className="mt-0.5 text-xs text-textMuted">
                  {formatDate(version.timestamp)}{selected && ' · open now'}{parent && ` · continues from the version of ${formatDate(parent.timestamp)}`}
                </p>
                {made.length > 0 && <p className="mt-0.5 text-xs text-textMuted">Run on this version: {made.join(', ')}</p>}
                {fork?.error && <p role="alert" className="mt-1 text-xs text-danger">{fork.error}</p>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!selected && version.hasSavedVersion !== false && (
                  <button type="button" onClick={() => onOpen(version.id)} className="btn btn-secondary text-xs">Open</button>
                )}
                {canFork && checkpoint && (fork?.job?.status === 'completed' && fork.job.resultAnalysisObjectId ? (
                  <button type="button" onClick={() => onOpenFork(fork.job.resultAnalysisObjectId)} className="btn btn-primary text-xs">Open branch</button>
                ) : (
                  <button type="button" onClick={() => onFork(checkpoint)} disabled={forkBusy}
                    title="Starts a separate copy from this version. Both keep their own history."
                    className="btn btn-secondary inline-flex items-center gap-1.5 text-xs disabled:opacity-50">
                    {forking && <Loader2 size={13} className="animate-spin" />}{forking ? 'Branching…' : 'Branch'}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
      {versions.length > shown.length && (
        <button type="button" onClick={() => setShowAll(true)} className="mt-2 text-sm font-medium text-primary hover:underline">
          Show all {versions.length} versions
        </button>
      )}
    </div>
  );
}
