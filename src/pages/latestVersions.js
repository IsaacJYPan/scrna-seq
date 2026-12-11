// Saved versions form a history like commits: each save or pipeline run makes
// a new version whose parent is the one it continued. Lists show the tip of
// each line of work (a branch), not every version along it. A subset starts a
// new line, so it does not hide the version it was cut from. The selected
// version is always listed, even when it is an older one opened from history.
//
// An R script, or a method that returns only tables and figures, also records an
// object under the analysis it read. That object holds output files (listed
// under Saved files), not a new version of the analysis, so it must not be
// listed or hide the analysis it was run on.
export function holdsOnlyFiles(obj) {
  return ['expert_r', 'trusted_method'].includes(obj.metadata?.analysisKind) && obj.hasSavedVersion === false;
}

export function latestVersions(objects, selectedIds = []) {
  const continued = new Set();
  for (const obj of objects) {
    if (obj.parentObjId && !obj.isSubset && !holdsOnlyFiles(obj)) continued.add(obj.parentObjId);
  }
  const selected = new Set(selectedIds);
  return objects.filter(obj => selected.has(obj.id) || (!continued.has(obj.id) && !holdsOnlyFiles(obj)));
}
