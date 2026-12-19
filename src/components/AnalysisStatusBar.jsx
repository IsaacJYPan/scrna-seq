import React from 'react';
import DetailsPopover from './DetailsPopover';
import { GitBranch, Info } from 'lucide-react';
import AiAuthorshipBadge from './AiAuthorshipBadge';

// Changes save automatically a few seconds after the analysis goes quiet, so
// the bar reports save state rather than asking for a Save click. A manual
// button appears only when a save failed.
const PHASE_LABEL = {
  saving: 'Saving…', opening: 'Saving…',
  pending: 'Still saving…', completed: 'All changes saved', error: 'Changes not saved',
};

// The part after " · " in a generated version name says how far the analysis
// went. Until a step's changes are saved, show the stage the live analysis is at.
const GENERATED_STAGE = /\s+\u00b7\s+(?:uploaded files|raw cells|QC preview|QC filtered|normalized|PCA|integrated|(?:spatial )?(?:clusters|cell types) \([^)]*\))$/i;
const LIVE_STAGE = { qc: 'QC filtered', normalize: 'normalized', pca: 'PCA', integrate: 'integrated', cluster: 'clusters', umap: 'clusters' };

export function liveDisplayName(name, { unsaved, step }) {
  const stage = unsaved ? LIVE_STAGE[step] : null;
  if (!stage || !name || !GENERATED_STAGE.test(name)) return name;
  return name.replace(GENERATED_STAGE, ` \u00b7 ${stage} (saving)`);
}

export default function AnalysisStatusBar({ datasetInfo, unsavedLiveChanges, lastLiveStep = null, checkpointSaveState, checkpointSaveBusy, onSave, onOpenHistory, onOpenBranches, reopening = false }) {
  if (!datasetInfo) return null;
  const phase = checkpointSaveState.phase;
  const liveAttached = datasetInfo.liveState === 'attached';
  const savedButNotOpened = phase === 'error' && checkpointSaveState.durableSaved;
  // Uploaded files before any pipeline run: nothing to save or open yet.
  const rawInput = datasetInfo.objectType === 'matrix' && !liveAttached;
  // While the app reopens the saved version by itself, say so rather than
  // offering an Open button that looks like a manual step.
  const opening = reopening && !liveAttached && !rawInput;
  // A dataset whose first load never finished has nothing saved to open.
  const empty = datasetInfo.hasSavedVersion === false && !liveAttached && !rawInput;
  const status = rawInput ? 'Uploaded files, not analyzed yet' : empty ? 'No data yet' : opening ? 'Opening your latest version…' : savedButNotOpened ? 'Saved; opening failed' : PHASE_LABEL[phase] || (unsavedLiveChanges ? 'Changes will save in a moment' : liveAttached ? 'All changes saved' : 'Viewing a saved version');
  const attention = phase === 'error' || phase === 'pending';
  const shownName = liveDisplayName(datasetInfo.displayName || datasetInfo.name, {
    unsaved: unsavedLiveChanges && liveAttached, step: lastLiveStep,
  });
  return <section aria-label="Analysis status" className={`min-w-0 lg:w-[36%] lg:max-w-sm lg:border-l border-border px-3 py-1 flex items-center justify-between gap-2 ${attention ? 'bg-amber-500/10' : 'bg-surface'}`}>
    <div className="min-w-0 flex-1">
      <p role="status" className="truncate text-xs font-medium text-text" title={status}>{status}</p>
      <div className="flex min-w-0 items-center gap-2">
        <p className="truncate text-xs text-textMuted" title={shownName}>{shownName || 'Selected analysis'}</p>
        <AiAuthorshipBadge authorship={datasetInfo.aiAuthorship} className="shrink-0" />
      </div>
    </div>
    <div className="shrink-0 flex items-center gap-2">
      {onOpenBranches && !rawInput && !empty && !opening && !attention && !unsavedLiveChanges && !checkpointSaveBusy && datasetInfo.hasSavedVersion !== false && (
        <button type="button" onClick={onOpenBranches} title="Branch or compare saved analyses"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10">
          <GitBranch size={14} aria-hidden="true" /> Branches
        </button>
      )}
      <DetailsPopover summaryClassName="inline-flex list-none min-h-8 min-w-8 cursor-pointer items-center justify-center rounded text-textMuted hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-primary" label={<><Info size={16} aria-hidden="true" /><span className="sr-only">Status details</span></>}>
        {phase !== 'idle' && <p className="mb-3" role={phase === 'error' ? 'alert' : undefined}>{checkpointSaveState.message}</p>}
        <p>{empty ? 'Loading this dataset did not finish, so there is nothing saved to open. Add it again with Add dataset on Projects, or remove it from its menu there.' : rawInput ? 'In Pipelines, preview QC or run the full pipeline.' : liveAttached ? 'Your work saves automatically a few seconds after each step finishes. Each save is kept in the history, so you can go back to any earlier point.' : 'This saved version is available for review. Open it from Runs & Results to continue analysis.'}</p>
        <button type="button" data-close-popover className="btn btn-secondary mt-3" onClick={onOpenHistory}>View history</button>
      </DetailsPopover>
      {phase === 'error' && !savedButNotOpened && unsavedLiveChanges
        ? <button type="button" className="btn btn-primary" disabled={checkpointSaveBusy} onClick={onSave} aria-label="Try saving again">Try again</button>
        : !rawInput && !empty && !opening && (savedButNotOpened || (!liveAttached && !unsavedLiveChanges)) && <button type="button" className="btn btn-secondary" aria-label="Open dataset from Runs & Results" onClick={onOpenHistory}>Open</button>}
    </div>
  </section>;
}
