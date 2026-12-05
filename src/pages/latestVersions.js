// Saved versions form a history like commits: each save or pipeline run makes
// a new version whose parent is the one it continued. Lists show the tip of
// each line of work (a branch), not every version along it. A subset starts a
// new line, so it does not hide the version it was cut from. The selected
// version is always listed, even when it is an older one opened from history.
export function latestVersions(objects, selectedIds = []) {
  const continued = new Set();
  for (const obj of objects) {
    if (obj.parentObjId && !obj.isSubset) continued.add(obj.parentObjId);
  }
  const selected = new Set(selectedIds);
  return objects.filter(obj => !continued.has(obj.id) || selected.has(obj.id));
}
