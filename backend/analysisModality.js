'use strict';

// What kind of data a version holds does not change when it is saved again or
// branched. The tissue map is offered from these fields, so a new version takes
// them from the one it came from.
function inheritedModality(metadata) {
  const spatial = metadata?.modality === 'spatial' || metadata?.source === 'spatial.seurat.v1';
  if (!spatial) return {};
  const platform = typeof metadata.platform === 'string' && /^[a-z0-9_]{1,40}$/.test(metadata.platform) ? metadata.platform : null;
  return { modality: 'spatial', ...(platform ? { platform } : {}) };
}

module.exports = { inheritedModality };
