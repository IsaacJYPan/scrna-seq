import { friendlyColumnName } from './columnLabels';

// Saved versions work like commits: each one continues from its parent and
// records what it changed. Results stay with the version they were made on, and
// remain in view on every later version.

const FULL_RUN_SOURCES = new Set([
  'pbmc.pipeline.v1', 'seurat.pipeline.v1', 'seurat.multisample.v1', 'spatial.seurat.v1',
]);
const MAP_NAMES = { pca: 'PCA', umap: 'UMAP', umap3d: '3D UMAP', tsne: 't-SNE', harmony: 'Harmony integration' };

const isSubset = (version) => Boolean(version?.isSubset || version?.metadata?.sourceType === 'subset');

/** The version with this id, then each one it continues from, newest first. A subset starts its own history. */
export function versionChain(versions = [], versionId = null) {
  const byId = new Map(versions.map((version) => [version.id, version]));
  const chain = [];
  const seen = new Set();
  let version = byId.get(versionId);
  while (version && !seen.has(version.id)) {
    seen.add(version.id);
    chain.push(version);
    version = isSubset(version) ? null : byId.get(version.parentObjId);
  }
  return chain;
}

/**
 * Every version in the open one's history, newest first: the ones it continues
 * from and the ones saved after it, so opening an earlier version hides nothing.
 */
export function versionHistory(versions = [], versionId = null) {
  const chain = versionChain(versions, versionId);
  if (!chain.length) return [];
  const isSave = (version) => version?.metadata?.source === 'checkpoint.save.v1' && !isSubset(version);
  // Saves all lead back to the run, branch or subset they started from.
  let start = chain.findIndex((version) => !isSave(version));
  if (start < 0) start = chain.length - 1;
  const included = new Set(chain.slice(0, start + 1).map((version) => version.id));
  for (let before = -1; before !== included.size;) {
    before = included.size;
    for (const version of versions) if (isSave(version) && included.has(version.parentObjId)) included.add(version.id);
  }
  const time = (version) => Date.parse(version.timestamp) || 0;
  const position = new Map(versionChain(versions, versionId).map((version, index) => [version.id, -index]));
  const saves = versions.filter((version) => included.has(version.id) && version.id !== chain[start].id)
    .sort((a, b) => time(b) - time(a) || (position.get(b.id) ?? 1) - (position.get(a.id) ?? 1));
  return [...saves, ...chain.slice(start)];
}

const count = (value) => Number(value).toLocaleString('en-US');
const list = (names, name) => names.map(name).join(', ');
const columnName = (name) => friendlyColumnName(name) || name;
const mapName = (name) => MAP_NAMES[name] || name;

/** Plain phrases for what a version changed, from the record its save made. */
export function describeChanges(changes) {
  const out = [];
  const { cells, genes, clusters } = changes;
  if (cells) {
    out.push(cells.from === cells.to ? `Different cells kept (${count(cells.to)})` : `Cells: ${count(cells.from)} → ${count(cells.to)}`);
  }
  if (genes) out.push(genes.from === genes.to ? 'Different genes kept' : `Genes: ${count(genes.from)} → ${count(genes.to)}`);
  if (changes.normalization) out.push('Normalization changed');
  if (changes.variableGenes) out.push('Variable genes changed');
  if (clusters) {
    if (!clusters.from) out.push(`${count(clusters.to)} clusters found`);
    else if (!clusters.to) out.push('Clusters removed');
    else out.push(clusters.from === clusters.to ? `Cells regrouped (${count(clusters.to)} clusters)` : `Clusters: ${count(clusters.from)} → ${count(clusters.to)}`);
  }
  if (changes.labelsAdded) out.push(`Labels added: ${list(changes.labelsAdded, columnName)}`);
  if (changes.labelsChanged) out.push(`Labels edited: ${list(changes.labelsChanged, columnName)}`);
  if (changes.labelsRemoved) out.push(`Labels removed: ${list(changes.labelsRemoved, columnName)}`);
  if (changes.mapsAdded) out.push(`Added ${list(changes.mapsAdded, mapName)}`);
  if (changes.mapsChanged) out.push(`Recalculated ${list(changes.mapsChanged, mapName)}`);
  if (changes.mapsRemoved) out.push(`Removed ${list(changes.mapsRemoved, mapName)}`);
  if (changes.grouping) out.push('Cells grouped by other labels');
  return out;
}

const sourceOf = (version) => version?.metadata?.source;
const recordedChanges = (version) => {
  if (sourceOf(version) === 'checkpoint.fork.v1') return {};
  const changes = version?.metadata?.summary?.changes;
  return changes && typeof changes === 'object' ? changes : null;
};

/** One line or more about a version, for the version list. */
export function describeVersion(version) {
  const source = sourceOf(version);
  const summary = version?.metadata?.summary || {};
  if (FULL_RUN_SOURCES.has(source)) {
    const cells = summary.nCells ?? version.cells;
    return ['Analyzed from the start', [
      cells ? `${count(cells)} cells` : null, summary.nClusters ? `${count(summary.nClusters)} clusters` : null,
    ].filter(Boolean).join(', ')].filter(Boolean);
  }
  if (source === 'checkpoint.fork.v1') return ['Branch made; nothing changed yet'];
  if (source === 'checkpoint.save.v1') {
    const changes = recordedChanges(version);
    if (!changes) return ['Saved. Changes were not recorded for this version.'];
    const phrases = describeChanges(changes);
    return phrases.length ? phrases : ['Saved with no changes'];
  }
  if (isSubset(version)) return ['Cells picked out of a larger dataset'];
  return ['First version'];
}

/**
 * What changed between an earlier version and the open one. `groups` is true
 * when the cells or clusters themselves changed, so a result made before then
 * may describe groups that no longer exist.
 */
export function changesSince(versions, earlierId, currentId) {
  if (!earlierId || !currentId || earlierId === currentId) return null;
  const chain = versionChain(versions, currentId);
  const end = chain.findIndex((version) => version.id === earlierId);
  if (end < 1) return null;
  const newer = chain.slice(0, end).reverse();
  const phrases = [];
  const labels = new Set();
  let groups = false;
  let unrecorded = false;
  for (const version of newer) {
    if (FULL_RUN_SOURCES.has(sourceOf(version))) {
      groups = true;
      phrases.push('Analysis run again from the start');
      continue;
    }
    const changes = recordedChanges(version);
    if (!changes) { unrecorded = true; continue; }
    if (changes.cells || changes.clusters) groups = true;
    for (const name of [...(changes.labelsChanged || []), ...(changes.labelsRemoved || [])]) labels.add(name);
    phrases.push(...describeChanges(changes));
  }
  return {
    phrases: [...new Set(phrases)], groups, unrecorded, labels: [...labels],
    // Whether this grouping still means what it did when the result was made.
    sameGroups: (column) => !groups && !unrecorded && column !== 'ident' && !labels.has(column),
  };
}
