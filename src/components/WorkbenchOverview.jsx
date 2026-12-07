import React from 'react';

const PROJECT_WRITE_ROLES = new Set(['owner', 'admin', 'analyst']);

export default function WorkbenchOverview({
  activeProject,
  selectedObject,
  activeProjectObjects,
  pipelineState,
  setActiveTab,
  setShowLoadModal,
  onReloadPbmcDemo,
}) {
  const hasProject = !!activeProject;
  const canWriteProject = PROJECT_WRITE_ROLES.has(activeProject?.role);
  const hasObject = !!selectedObject;
  const hasObjectsInProject = activeProjectObjects.length > 0;

  const liveAttached = selectedObject?.liveState === 'attached';
  let nextAction = 'Select or create a project.';
  let actionLabel = 'Create project';
  let action = null;
  if (hasProject && !hasObject && hasObjectsInProject) {
    nextAction =
      'Select a dataset from the project list below before opening analysis tools.';
    actionLabel = 'Select analysis';
  } else if (hasProject && !hasObject) {
    if (canWriteProject) {
      // The Datasets empty state below explains how to add one, so this
      // summary does not repeat it.
      nextAction = '';
      actionLabel = 'Add dataset';
    } else {
      nextAction =
        'This project is read-only for your role. You can inspect datasets, results, and lineage when they are available.';
    }
  } else if (hasProject && hasObject && !liveAttached) {
    if (selectedObject?.metadata?.curatedDemo === true) {
      nextAction =
        'Open Runs & Results to restore this dataset.';
      actionLabel = 'Open Runs & Results';
      action = () => setActiveTab('history');
    } else if (selectedObject?.source === 'pbmc3k_demo' && typeof onReloadPbmcDemo === 'function') {
      nextAction =
        'Reload the PBMC dataset to continue your analysis.';
      actionLabel = 'Reload PBMC demo';
      action = onReloadPbmcDemo;
    } else if (selectedObject?.objectType === 'matrix') {
      // Uploaded files that no pipeline has processed yet: they are not a
      // failed load, they are waiting for a run.
      nextAction = 'These files have not been analyzed yet. Run a pipeline on them from Pipelines.';
      actionLabel = 'Open Pipelines';
      action = () => setActiveTab('pipeline-manager');
    } else if (selectedObject?.hasSavedVersion === false) {
      // Its first load never finished, so there is no saved version to open.
      nextAction = canWriteProject
        ? 'Loading this dataset did not finish, so it has no data yet. Load it again, or remove it from its menu below.'
        : 'Loading this dataset did not finish, so it has no data yet.';
      actionLabel = 'Add dataset';
      if (canWriteProject && typeof setShowLoadModal === 'function') action = () => setShowLoadModal(true);
    } else {
      nextAction =
        'Open a saved version from Runs & Results to continue your analysis.';
      actionLabel = 'Open Runs & Results';
      action = () => setActiveTab('history');
    }
  } else if (hasProject && hasObject && !pipelineState?.qc) {
    nextAction = 'Review cell quality and choose filtering thresholds.';
    actionLabel = 'Open Quality Control';
    action = () => setActiveTab('qc');
  } else if (hasProject && hasObject && !pipelineState?.normalize) {
    nextAction = 'Run normalization before PCA and clustering.';
    actionLabel = 'Open Normalize';
    action = () => setActiveTab('normalize');
  } else if (hasProject && hasObject && !pipelineState?.pca) {
    nextAction = 'Run PCA to unlock clustering and UMAP.';
    actionLabel = 'Open PCA';
    action = () => setActiveTab('pca');
  } else if (hasProject && hasObject) {
    nextAction = 'Look at the clusters on the UMAP and the genes that set them apart.';
    actionLabel = 'Open UMAP';
    action = () => setActiveTab('umap');
  }

  if (!hasProject || !hasObjectsInProject) return null;

  return (
    <section
      aria-label="Current analysis"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          {/* The selected dataset's name is on its card below, so this only says what to do next. */}
          <h3 className="text-sm font-semibold text-text">{hasObject ? 'Next step' : 'No dataset selected'}</h3>
          {nextAction && <p className="mt-1 max-w-2xl text-sm leading-relaxed text-textMuted">{nextAction}</p>}
        </div>
        {action && (
          <button onClick={action} className="btn btn-primary text-sm">
            {actionLabel}
          </button>
        )}
      </div>
    </section>
  );
}
