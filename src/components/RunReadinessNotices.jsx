import React from 'react';

const NOTICE = 'rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200';

export function Notice({ children, ...props }) {
  return <div className={NOTICE} {...props}>{children}</div>;
}

// The reasons a person cannot start a run on the selected dataset, shown
// above an analysis page's settings. Each page words the first two itself.
export default function RunReadinessNotices({
  isDbBackedObject, canWriteProject, ownsPrivateLiveObject, workspaceOpen, computeReady,
  datasetInfo, setActiveTab, noDatasetText, readOnlyText, notOpenNotice, computeNeedsWorkspace = true,
}) {
  const ownRun = isDbBackedObject && canWriteProject && ownsPrivateLiveObject;
  const reloadDemo = datasetInfo?.source === 'pbmc3k_demo' && datasetInfo?.metadata?.curatedDemo !== true;
  return (
    <>
      {!isDbBackedObject && <Notice>{noDatasetText}</Notice>}

      {isDbBackedObject && !canWriteProject && <Notice>{readOnlyText}</Notice>}

      {isDbBackedObject && canWriteProject && !ownsPrivateLiveObject && (
        <Notice>
          This analysis belongs to another member. Use Runs &amp; Results to create a branch from its saved version in your own private analysis workspace.
          <button onClick={() => setActiveTab?.('history')} className="btn btn-secondary ml-3 text-xs">Open Runs &amp; Results</button>
        </Notice>
      )}

      {ownRun && !workspaceOpen && (
        <Notice>
          {notOpenNotice || (
            <>
              This dataset is not open in your private analysis workspace yet. {reloadDemo ? 'Return to the workspace to reload the built-in PBMC demo.' : 'Open Runs & Results to open its saved version.'}
              <button onClick={() => setActiveTab?.(reloadDemo ? 'workspace' : 'history')} className="btn btn-secondary ml-3 text-xs">
                {reloadDemo ? 'Open workspace' : 'Open Runs & Results'}
              </button>
            </>
          )}
        </Notice>
      )}

      {ownRun && (workspaceOpen || !computeNeedsWorkspace) && !computeReady && (
        <Notice>
          Analyses cannot run right now. You can still start this one; it waits in line and begins when the server or your computer is back.
        </Notice>
      )}
    </>
  );
}
