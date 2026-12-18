'use strict';

const MAX_DISPLAY_NAME_LENGTH = 200;

function analysisBaseName(value) {
  let name = typeof value === 'string' ? value.trim() : '';
  if (!name) return 'Analysis';

  let previous;
  do {
    previous = name;
    name = name.replace(/^(?:Saved\s+|Fork of\s+)/i, '').trim();
  } while (name && name !== previous);

  // Remove a prior generated version suffix so repeated save/fork operations do
  // not grow names indefinitely. User-authored names without this exact suffix
  // remain untouched.
  name = name.replace(/\s+\u00b7\s+(?:Saved|Branch)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}Z$/i, '').trim();
  return name || 'Analysis';
}

function formatUtcMinute(value) {
  let normalized = value || Date.now();
  // pgDatabase's canonical TIMESTAMPTZ wire value is UTC but intentionally
  // omits an offset ("YYYY-MM-DD HH:MM:SS"). Date parses that shape as local
  // time, which shifted generated version labels on non-UTC hosts. Preserve the
  // database contract while making its UTC meaning explicit at this boundary.
  if (typeof normalized === 'string'
    && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(normalized.trim())) {
    normalized = `${normalized.trim().replace(' ', 'T')}Z`;
  }
  const date = new Date(normalized);
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  return safe.toISOString().slice(0, 16).replace('T', ' ') + 'Z';
}

function derivedAnalysisDisplayName(sourceName, kind, createdAt) {
  const label = kind === 'branch' ? 'Branch' : 'Saved';
  const suffix = ` \u00b7 ${label} ${formatUtcMinute(createdAt)}`;
  const maxBaseLength = Math.max(1, MAX_DISPLAY_NAME_LENGTH - suffix.length);
  return `${analysisBaseName(sourceName).slice(0, maxBaseLength).trim()}${suffix}`;
}

// A saved version is named for what it now holds, not when it was saved
// (its time is in the history). The one setting names carry, the clustering
// resolution, follows the live analysis.
// The part after " · " in a generated name says how far the analysis went.
const GENERATED_STAGE = /\s+\u00b7\s+(?:raw cells|QC preview|QC filtered|normalized|PCA|(?:spatial )?(?:clusters|cell types) \([^)]*\))$/i;
const STAGE_LABELS = { raw: 'raw cells', qc: 'QC filtered', normalize: 'normalized', pca: 'PCA' };

function savedVersionDisplayName(sourceName, { resolution, stage, cells } = {}) {
  let name = analysisBaseName(sourceName);
  // Re-running an earlier step (QC again, say) drops later results, so a
  // generated name follows the steps the saved data has actually been through.
  const label = STAGE_LABELS[stage];
  // Clusters named as cell types (set as the current identities) show as
  // "cell types"; going back to cluster numbers shows "clusters" again.
  const grouping = stage === 'annotate' ? 'cell types' : 'clusters';
  if (label && GENERATED_STAGE.test(name)) name = name.replace(GENERATED_STAGE, ` \u00b7 ${label}`);
  else if (['cluster', 'umap', 'annotate'].includes(stage) && GENERATED_STAGE.test(name)) {
    if (/(?:clusters|cell types) \(/i.test(name)) {
      name = name.replace(/\b(?:clusters|cell types) \(([^)]*)\)$/i, `${grouping} ($1)`);
    } else if (typeof resolution === 'number' && Number.isFinite(resolution)) {
      name = name.replace(GENERATED_STAGE, ` \u00b7 ${grouping} (resolution ${resolution})`);
    }
  }
  if (typeof resolution === 'number' && Number.isFinite(resolution)) {
    const value = String(Math.round(resolution * 1000) / 1000);
    name = name.replace(/\bresolution \d+(?:\.\d+)?/i, `resolution ${value}`);
  }
  // The count follows the saved data (removing cells changes it). Other run
  // settings are left out: a step run since then may have used different ones.
  name = name.replace(/( \u00b7 (?:spatial )?(?:clusters|cell types) \()([^)]*)\)$/, (match, start, details) => {
    const kept = details.split(/, (?!\d{3}\b)/)
      .filter((part) => !/^(?:[\d,]+ (?:cells|spots|variable genes|PCs)|SCTransform)$/.test(part));
    const unit = start.includes('spatial') ? 'spots' : 'cells';
    const count = Number.isSafeInteger(cells) && cells >= 0 ? [`${cells.toLocaleString('en-US')} ${unit}`] : [];
    return `${start}${[...kept, ...count].join(', ')})`;
  });
  return name.slice(0, MAX_DISPLAY_NAME_LENGTH).trim() || 'Analysis';
}

module.exports = {
  analysisBaseName,
  derivedAnalysisDisplayName,
  savedVersionDisplayName,
};
