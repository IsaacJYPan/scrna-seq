import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, Tags } from 'lucide-react';
import { isTransientComputeBusy, publicErrorMessage, responseError } from '../publicError';

// Mirrors the R-side rule for a column that can become the active identity
// and the Study Design "cell type column" field.
const COLUMN_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const PROTECTED_COLUMNS = new Set(['seurat_clusters', 'nCount_RNA', 'nFeature_RNA', 'percent.mt']);
const MAX_LABEL_CHARS = 80;
const SOURCE_COLUMN = 'seurat_clusters';

function clusterSortKey(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

// Genes detected in few of a cluster's cells can top a fold-change ranking
// while saying little about what the cluster is. Within each cluster's preview
// (already in rank order), list widely detected markers first.
const WIDELY_DETECTED = 0.25;

export function topGenesByGroup(markers, perGroup = 5) {
  const rowsByGroup = new Map();
  for (const marker of Array.isArray(markers) ? markers : []) {
    const group = marker?.group === undefined || marker?.group === null ? null : String(marker.group);
    if (group === null || typeof marker.gene !== 'string') continue;
    rowsByGroup.set(group, [...(rowsByGroup.get(group) || []), marker]);
  }
  const byGroup = new Map();
  for (const [group, rows] of rowsByGroup) {
    const wide = rows.filter(row => !(Number(row.pct1) < WIDELY_DETECTED));
    const narrow = rows.filter(row => Number(row.pct1) < WIDELY_DETECTED);
    byGroup.set(group, [...wide, ...narrow].slice(0, perGroup).map(row => row.gene));
  }
  return byGroup;
}

export function validateAnnotation({ columnName, labels, clusters, leftOut = new Set() }) {
  const name = String(columnName || '').trim();
  if (!COLUMN_NAME_PATTERN.test(name)) {
    return 'Column name must start with a letter and use only letters, numbers, ".", "_" or "-" (64 characters at most).';
  }
  if (PROTECTED_COLUMNS.has(name)) return `"${name}" holds computed values. Choose a new column name, such as cell_type.`;
  const named = clusters.filter(cluster => !leftOut.has(cluster));
  if (!named.length) return 'Label at least one cluster; every cluster is left out.';
  const missing = named.filter(cluster => !String(labels[cluster] || '').trim());
  if (missing.length) return `Label every cluster or leave it out before applying (${missing.length} remaining).`;
  const tooLong = named.find(cluster => String(labels[cluster]).trim().length > MAX_LABEL_CHARS);
  if (tooLong !== undefined) return `The label for cluster ${tooLong} is longer than ${MAX_LABEL_CHARS} characters.`;
  // eslint-disable-next-line no-control-regex
  if (named.some(cluster => /[\u0000-\u001f\u007f]/.test(String(labels[cluster])))) return 'Labels cannot contain control characters.';
  return null;
}

export const CLUSTERS_MISSING_MESSAGE = 'This analysis has no clusters yet. Run clustering, then refresh clusters.';
export const CLUSTERS_BUSY_MESSAGE = 'R is still busy with this analysis, for example loading a large saved version. Wait a moment, then select Refresh clusters.';

// Only a missing cluster column means clustering has not run. While R is
// loading or busy with a large object, the request is refused, times out or
// finds no object yet; saying "run clustering" then sends the researcher the
// wrong way.
export function clusterLoadErrorMessage(loadError) {
  const raw = String(loadError?.message || loadError || '');
  if (/was not found in object metadata/i.test(raw)) return CLUSTERS_MISSING_MESSAGE;
  if (/^no object loaded$/i.test(raw.trim()) || isTransientComputeBusy(loadError)) return CLUSTERS_BUSY_MESSAGE;
  return publicErrorMessage(loadError, CLUSTERS_BUSY_MESSAGE);
}

export default function ClusterAnnotationPanel({
  callApi,
  liveObjectAttached,
  markers,
  markersOutdated = false,
  unsavedLiveChanges = false,
  onSaveCurrentAnalysis,
  checkpointSaveBusy = false,
}) {
  const [clusters, setClusters] = useState([]);
  const [labels, setLabels] = useState({});
  // Clusters to leave out, such as low-quality cells: no label, so analyses
  // by the new column skip them.
  const [leftOut, setLeftOut] = useState(() => new Set());
  const [columnName, setColumnName] = useState('cell_type');
  const [setIdentity, setSetIdentity] = useState(true);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState(null);
  const [applied, setApplied] = useState(null);
  const [prefilledFrom, setPrefilledFrom] = useState(null);
  const columnRef = useRef(columnName);
  columnRef.current = columnName;

  const loadClusters = useCallback(async () => {
    // The app's own save holds R for the checkpoint; asking for clusters then
    // only reports R as busy. They load again once the save has finished.
    if (!liveObjectAttached || checkpointSaveBusy || typeof callApi !== 'function') return;
    setLoading(true);
    setError(null);
    try {
      let data;
      // Other views on the page can briefly hold this user's shared R slot.
      for (let attempt = 0; attempt < 6; attempt += 1) {
        // Ask for the labels already in the target column, so applied labels
        // show again instead of an empty form.
        const by = String(columnRef.current || '').trim();
        const byQuery = COLUMN_NAME_PATTERN.test(by) ? `&by=${encodeURIComponent(by)}` : '';
        data = await callApi(`/meta-values?column=${encodeURIComponent(SOURCE_COLUMN)}${byQuery}`, {}, { useCache: false });
        if (!isTransientComputeBusy(data?.error) || attempt === 5) break;
        await new Promise(resolve => window.setTimeout(resolve, 400 * (attempt + 1)));
      }
      if (data?.error) throw responseError(data);
      const values = (Array.isArray(data?.values) ? data.values : [])
        .filter(row => row && row.value !== undefined && row.value !== null)
        .map(row => ({ value: String(row.value), count: Number(row.count) || 0, label: typeof row.label === 'string' ? row.label : '' }))
        .sort((a, b) => clusterSortKey(a.value) - clusterSortKey(b.value) || a.value.localeCompare(b.value));
      setClusters(values);
      setLabels(current => Object.fromEntries(values.map(row => [row.value, current[row.value] || row.label || ''])));
      setPrefilledFrom(values.some(row => row.label) && typeof data?.by === 'string' ? data.by : null);
      if (data?.truncated) setError('This object has more clusters than can be labeled here. Use the Inspect step to map them.');
    } catch (loadError) {
      setError(clusterLoadErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [callApi, liveObjectAttached, checkpointSaveBusy]);

  useEffect(() => { loadClusters(); }, [loadClusters]);

  // Cluster 4 of an earlier clustering is not cluster 4 of this one, so genes
  // from before a change are left out rather than shown beside the wrong cells.
  const markerHints = useMemo(() => topGenesByGroup(markersOutdated ? null : markers), [markers, markersOutdated]);
  const clusterIds = clusters.map(row => row.value);
  const validationError = clusters.length ? validateAnnotation({ columnName, labels, clusters: clusterIds, leftOut }) : null;
  const namedIds = clusterIds.filter(cluster => !leftOut.has(cluster));
  const distinctLabels = new Set(namedIds.map(cluster => String(labels[cluster] || '').trim()).filter(Boolean));

  const apply = async () => {
    if (validationError || applying) return;
    setApplying(true);
    setError(null);
    setApplied(null);
    try {
      const mapping = Object.fromEntries(namedIds.map(cluster => [cluster, String(labels[cluster]).trim()]));
      const exclude = clusterIds.filter(cluster => leftOut.has(cluster));
      const data = await callApi('/add-meta-mapping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_col: SOURCE_COLUMN,
          new_col: columnName.trim(),
          mapping,
          ...(exclude.length ? { exclude } : {}),
          set_identity: setIdentity,
        }),
      }, { useCache: false });
      if (data?.error) throw responseError(data);
      setApplied({
        column: columnName.trim(),
        identity: setIdentity,
        levels: [...distinctLabels],
        mappedCells: data?.mapped_cells,
        leftOutCells: data?.left_out_cells,
      });
    } catch (applyError) {
      setError(publicErrorMessage(applyError, 'Cluster labels could not be applied.'));
    } finally {
      setApplying(false);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-surface/50 p-5" aria-labelledby="cluster-annotation-heading" data-testid="cluster-annotation-panel">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="cluster-annotation-heading" className="flex items-center gap-2 text-lg font-bold text-text">
            <Tags size={18} className="text-primary" /> Annotate clusters
          </h3>
          <p className="mt-1 max-w-3xl text-sm text-textMuted">
            Name each cluster from its marker genes. The names are saved as a new label next to the cluster numbers, which stay as they are. Leave out a cluster of low-quality cells or doublets instead of naming it: its cells get no label, so comparisons by this column skip them.
          </p>
        </div>
        <button type="button" className="btn btn-secondary inline-flex items-center gap-2 text-sm" onClick={loadClusters} disabled={loading || !liveObjectAttached}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh clusters
        </button>
      </div>

      {!liveObjectAttached ? (
        <p className="text-sm text-textMuted">Open this saved version in your private analysis workspace to annotate its clusters.</p>
      ) : loading && !clusters.length ? (
        <p className="flex items-center gap-2 text-sm text-textMuted"><Loader2 size={14} className="animate-spin" /> Loading clusters…</p>
      ) : clusters.length === 0 ? (
        error
          ? <p className="text-sm text-amber-700 dark:text-amber-300" role="alert">{error}</p>
          : <p className="text-sm text-textMuted">No clusters found. Run clustering, then refresh.</p>
      ) : (
        <div className="space-y-4">
          {prefilledFrom && (
            <p className="text-xs text-textMuted" role="status">
              Labels already in <code className="font-mono">{prefilledFrom}</code> are filled in. Edit them and apply again to update the column.
            </p>
          )}
          {markersOutdated && markers?.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-300" role="note">
              The clusters may have changed since the marker genes above were found, so they are not listed here. Run marker analysis again to see genes for these clusters.
            </p>
          )}
          {/* On phones each cluster stacks into a row with a full-width label
              field; a horizontally scrolling table hid the only editable column. */}
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-sm sm:min-w-[560px]">
              <thead className="hidden bg-background text-xs font-medium text-textMuted sm:table-header-group">
                <tr>
                  <th className="p-3">Cluster</th>
                  <th className="p-3">Cells</th>
                  <th className="p-3">Top markers</th>
                  <th className="p-3">Label</th>
                  <th className="p-3">Leave out</th>
                </tr>
              </thead>
              <tbody className="block divide-y divide-border/40 bg-surface/70 sm:table-row-group">
                {clusters.map((row, index) => (
                  <tr key={row.value} className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 p-3 sm:table-row sm:p-0">
                    <td className="font-mono text-text sm:p-3"><span className="font-sans text-textMuted sm:hidden">Cluster </span>{row.value}</td>
                    <td className="text-right font-mono text-textMuted sm:p-3 sm:text-left">{row.count.toLocaleString()}<span className="font-sans sm:hidden"> cells</span></td>
                    <td className={`col-span-2 text-xs text-textMuted sm:p-3 ${markerHints.get(row.value)?.length ? '' : 'hidden sm:table-cell'}`}>{(markerHints.get(row.value) || []).join(', ') || '—'}</td>
                    <td className="col-span-2 pt-1 sm:p-3">
                      <input
                        type="text"
                        className="input w-full"
                        aria-label={`Label for cluster ${row.value}`}
                        maxLength={MAX_LABEL_CHARS}
                        value={leftOut.has(row.value) ? '' : labels[row.value] || ''}
                        disabled={leftOut.has(row.value)}
                        placeholder={leftOut.has(row.value) ? 'Left out' : index === 0 ? 'e.g. CD14+ monocytes' : undefined}
                        onChange={event => setLabels(current => ({ ...current, [row.value]: event.target.value }))}
                      />
                    </td>
                    <td className="col-span-2 text-xs text-textMuted sm:p-3">
                      <label className="inline-flex items-center gap-2">
                        <input type="checkbox" aria-label={`Leave out cluster ${row.value}`} checked={leftOut.has(row.value)}
                          onChange={event => setLeftOut(current => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(row.value); else next.delete(row.value);
                            return next;
                          })} />
                        <span className="sm:hidden">Leave out</span>
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="text-sm text-text">
              Column name
              <input
                type="text"
                className="input mt-1 block w-full font-mono"
                aria-label="Annotation column name"
                value={columnName}
                maxLength={64}
                onChange={event => setColumnName(event.target.value)}
              />
              <span className="mt-1 block text-xs text-textMuted">Use this name as the cell type column in Study Design.</span>
            </label>
            <label className="flex items-start gap-2 text-sm text-text md:mt-6">
              <input type="checkbox" className="mt-1" checked={setIdentity} onChange={event => setSetIdentity(event.target.checked)} />
              <span>
                Use these labels as the current identities
                <span className="block text-xs text-textMuted">UMAP, dot plots, and analyses run with &ldquo;Current identities&rdquo; then group cells by label.</span>
              </span>
            </label>
          </div>

          {validationError && <p className="text-xs text-textMuted" role="status">{validationError}</p>}
          {error && <p className="text-sm text-rose-600 dark:text-rose-300" role="alert">{error}</p>}

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary inline-flex items-center gap-2" onClick={apply} disabled={Boolean(validationError) || applying || checkpointSaveBusy}>
              {applying ? <Loader2 size={15} className="animate-spin" /> : <Tags size={15} />}
              Apply {distinctLabels.size || ''} label{distinctLabels.size === 1 ? '' : 's'}
            </button>
          </div>

          {applied && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-text" role="status">
              <div className="mb-1 flex items-center gap-2 font-bold">
                <CheckCircle2 size={16} className="text-emerald-600 dark:text-emerald-300" />
                Added <code className="font-mono">{applied.column}</code>{applied.identity ? ' and set it as the current identities' : ''}
              </div>
              <p className="text-textMuted">
                {applied.levels.length} cell type{applied.levels.length === 1 ? '' : 's'}: {applied.levels.join(', ')}.
                {applied.leftOutCells > 0 && ` ${Number(applied.leftOutCells).toLocaleString()} cells left out.`}
                {unsavedLiveChanges
                  ? ' Background runs (markers, condition comparisons, CellChat) use the labels once the analysis is saved.'
                  : ' Saved: background runs (markers, condition comparisons, CellChat) will use them.'}
              </p>
              {unsavedLiveChanges && typeof onSaveCurrentAnalysis === 'function' && (
                <button type="button" className="btn btn-secondary mt-3 text-sm" onClick={() => onSaveCurrentAnalysis()} disabled={checkpointSaveBusy}>
                  {checkpointSaveBusy ? 'Saving…' : 'Save analysis'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
