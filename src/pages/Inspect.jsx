import LiveUnavailable from '../components/LiveUnavailable';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Database, Tag, Scissors, FileSpreadsheet,
  RefreshCw, CheckSquare, Square, AlertTriangle,
  Check, Plus
} from 'lucide-react';
import { publicErrorMessage, responseError } from '../publicError';
import { friendlyColumnName } from '../columnLabels';

function roundShown(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return Math.abs(n) >= 100 ? Math.round(n).toLocaleString() : String(Math.round(n * 100) / 100);
}

// Removed API constant
// ── Helpers ────────────────────────────────────────────────────────

function Badge({ children, color = 'primary' }) {
  const palette = {
    primary: 'bg-primary/15 text-blue-400 border-blue-400/30',
    green:   'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
    amber:   'bg-amber-500/15 text-amber-400 border-amber-500/30',
    slate:   'bg-slate-800 text-slate-300 border-slate-600',
  };
  return (
    <span className={`px-2 py-0.5 rounded-full text-xs font-medium border ${palette[color]}`}>
      {children}
    </span>
  );
}

function Spinner() {
  return <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />;
}

function forceArray(val) {
  if (val == null) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === 'object') return []; // ignore {} empty lists from R jsonlite
  return [val];
}

// ── Tab components ─────────────────────────────────────────────────

const STEP_NAMES = { pca: 'PCA', umap: 'UMAP', tsne: 't-SNE', harmony: 'Integration (Harmony)', integrated_pca: 'Integration (PCA)' };

function OverviewTab({ info }) {
  const measures = [
    ['nCount_RNA', 'RNA counts'], ['nFeature_RNA', 'Genes detected'], ['percent.mt', 'Mitochondrial RNA (%)'],
  ].flatMap(([key, label]) => {
    const col = info.meta_cols?.find(item => String(item?.name) === key);
    return col && [col.min, col.mean, col.max].some(Number.isFinite) ? [{ label, col }] : [];
  });
  const assays = forceArray(info.assays).filter(v => typeof v === 'string');
  const reductions = forceArray(info.reductions).filter(v => typeof v === 'string');

  return (
    <div className="space-y-6">
      <section aria-label="Dataset summary" className="rounded-xl border border-border bg-surface p-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-textMuted">Cells</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums text-text">{info.n_cells?.toLocaleString() ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-sm text-textMuted">Genes measured</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums text-text">{info.n_features?.toLocaleString() ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-sm text-textMuted">Cell information columns</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums text-text">{info.n_meta_columns ?? info.meta_cols?.length ?? '—'}</dd>
          </div>
        </dl>
        {assays.length > 1 && (
          <p className="mt-4 border-t border-border pt-3 text-sm text-textMuted">
            Measurement sets: {assays.map(a => a === info.active_assay ? `${a} (in use)` : a).join(', ')}
          </p>
        )}
      </section>

      {measures.length > 0 && (
        <table className="w-full text-sm tabular-nums text-right">
          <caption className="mb-2 text-left font-medium">Per-cell measurements</caption>
          <thead className="text-xs text-textMuted"><tr>
            <th className="text-left">Measure</th><th>Min</th><th>Mean</th><th>Max</th>
          </tr></thead>
          <tbody>{measures.map(({ label, col }) => (
            <tr key={label} className="border-t border-border">
              <th scope="row" className="py-2 text-left font-normal">{label}</th>
              {[col.min, col.mean, col.max].map((value, i) =>
                <td className="pl-1" key={i}>{Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 4 }) : '—'}</td>)}
            </tr>
          ))}</tbody>
        </table>
      )}

      <div>
        <h3 className="mb-2 text-sm font-medium text-text">Maps and summaries computed</h3>
        {reductions.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {reductions.map(r => (
              <Badge key={r} color="slate">{STEP_NAMES[r.toLowerCase()] || r} ✓</Badge>
            ))}
          </div>
        ) : (
          <p className="text-sm text-textMuted">None yet. PCA and UMAP add them.</p>
        )}
      </div>
    </div>
  );
}

function MetadataTab({ info }) {
  const [search, setSearch] = useState('');
  // Defensively coerce name to string — jsonlite occasionally wraps length-1 R
  // character vectors as JSON arrays instead of scalars in nested list contexts.
  const toStr = (v) => (Array.isArray(v) ? v[0] : v) ?? '';
  const cols = (info.meta_cols || []).filter(c =>
    c && toStr(c.name).toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-4">
      <input
        type="text"
        placeholder="Find a column…"
        value={search}
        onChange={e => setSearch(e.target.value)}
        aria-label="Find a column"
        className="w-full bg-surface border border-border rounded-lg px-3 py-2 text-sm text-text placeholder:text-textMuted focus:outline-none focus:border-primary"
      />
      <div className="space-y-2 max-h-[480px] overflow-y-auto custom-scrollbar pr-1">
        {cols.map(col => (
          <div key={toStr(col.name)} className="bg-surface border border-border rounded-xl p-3">
            <div className="flex items-baseline justify-between gap-3 mb-1.5">
              <span className="min-w-0 text-sm font-medium text-text">
                {friendlyColumnName(toStr(col.name)) || <span className="font-mono">{toStr(col.name)}</span>}
                {friendlyColumnName(toStr(col.name)) && <span className="ml-2 font-mono text-xs text-textMuted">{toStr(col.name)}</span>}
              </span>
              <span className="shrink-0 text-xs text-textMuted">{toStr(col.type) === 'numeric' ? 'Numbers' : 'Categories'}</span>
            </div>
            <div className="text-xs text-textMuted tabular-nums">
              {toStr(col.type) === 'numeric' ? (
                <span>Lowest {roundShown(col.min)} · average {roundShown(col.mean)} · highest {roundShown(col.max)}</span>
              ) : (
                <span>
                  {col.n_unique} {Number(col.n_unique) === 1 ? 'value' : 'values'}: {forceArray(col.preview).join(', ')}
                  {col.n_unique > 5 && ' …'}
                </span>
              )}
            </div>
          </div>
        ))}
        {cols.length === 0 && (
          <p className="text-textMuted text-sm text-center py-8">No columns match.</p>
        )}
      </div>
    </div>
  );
}

function AddMetadataTab({ onMetaAdded, info, callApi, legacyLiveMutationToolsEnabled = false }) {
  const [mode, setMode] = useState(legacyLiveMutationToolsEnabled ? 'csv' : 'map');
  
  // ── CSV Mode State ──
  const [csvPath, setCsvPath] = useState(null);
  const [columns, setColumns] = useState([]);
  const [keyColumn, setKeyColumn] = useState('');
  const [selectedCols, setSelectedCols] = useState([]);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  // ── Map Mode State ──
  const [sourceCol, setSourceCol] = useState('');
  const [newCol, setNewCol] = useState('');
  const [sourceVals, setSourceVals] = useState([]);
  const [mapping, setMapping] = useState({});
  const [loadingVals, setLoadingVals] = useState(false);
  const [mappingSubmitting, setMappingSubmitting] = useState(false);

  // Fetch values when source column changes
  useEffect(() => {
    if (!sourceCol) { setSourceVals([]); setMapping({}); return; }
    setLoadingVals(true);
    callApi(`/meta-values?column=${encodeURIComponent(sourceCol)}`)
      .then(data => {
        setSourceVals(data.values || []);
        const initialMap = {};
        (data.values || []).forEach(v => { initialMap[v.value] = ''; });
        setMapping(initialMap);
        setLoadingVals(false);
      })
      .catch(() => setLoadingVals(false));
  }, [sourceCol, callApi]);

  const pickCsv = async () => {
    const path = await window.electronAPI?.openDataFileDialog('csv');
    if (!path) return;
    setCsvPath(path);
    setResult(null);
    setError(null);
    const data = await callApi(`/csv-columns?path=${encodeURIComponent(path)}`);
    if (data.error) { setError(publicErrorMessage(data.error)); return; }
    setColumns(data.columns || []);
    setKeyColumn(data.columns?.[0] || '');
    setSelectedCols(data.columns?.slice(1) || []);
  };

  const toggleCol = (col) => {
    setSelectedCols(prev =>
      prev.includes(col) ? prev.filter(c => c !== col) : [...prev, col]
    );
  };

  const doImport = async () => {
    if (!csvPath || !keyColumn || selectedCols.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        csv_path: csvPath,
        key_column: keyColumn,
        value_columns: selectedCols.join(','),
      });
      const data = await callApi(`/add-metadata?${params}`);
      if (data.error) throw responseError(data);
      else { setResult(data); onMetaAdded?.(); }
    } catch (e) {
      setError(publicErrorMessage(e));
    }
    setImporting(false);
  };

  const doMap = async () => {
    if (!sourceCol || !newCol.trim()) return;
    setMappingSubmitting(true);
    setError(null);
    try {
      const data = await callApi('/add-meta-mapping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_col: sourceCol,
          new_col: newCol.trim(),
          mapping: mapping,
        }),
      });
      if (data.error) throw responseError(data);
      else { setResult(data); onMetaAdded?.(); }
    } catch (e) {
      setError(publicErrorMessage(e));
    }
    setMappingSubmitting(false);
  };

  return (
    <div className="space-y-5">
      {legacyLiveMutationToolsEnabled && (
        <div className="flex bg-surface border border-border p-1 rounded-xl" role="group" aria-label="How to add">
          {[['csv', 'Import a table'], ['map', 'Name groups of an existing column']].map(([id, label]) => (
            <button
              key={id}
              onClick={() => { setMode(id); setResult(null); setError(null); }}
              aria-pressed={mode === id}
              className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-all ${
                mode === id ? 'bg-primary/10 text-text shadow-sm' : 'text-textMuted hover:text-text'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {mode === 'csv' && (
        <>
          <p className="text-xs text-slate-400 leading-relaxed">
            Import a CSV/TSV file and join its columns to the dataset by cell barcode.
            The key column must contain barcodes exactly matching those in the dataset.
          </p>

      {/* File picker */}
      <div>
        <button
          onClick={pickCsv}
          className="w-full border-2 border-dashed border-slate-700 hover:border-primary/50 rounded-xl p-5 text-center transition-all group"
        >
          <FileSpreadsheet size={24} className="mx-auto mb-2 text-slate-400 group-hover:text-primary transition-colors" />
          <div className="text-sm font-bold text-slate-400 group-hover:text-white transition-colors">
            {csvPath ? csvPath.split(/[/\\]/).pop() : 'Click to select CSV / TSV'}
          </div>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-red-400 text-xs bg-red-900/20 border border-red-900/40 rounded-lg p-3">
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          {error}
        </div>
      )}

      {columns.length > 0 && (
        <>
          {/* Key column */}
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">
              Barcode / Key Column
            </label>
            <select
              value={keyColumn}
              onChange={e => setKeyColumn(e.target.value)}
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-primary"
            >
              {columns.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          {/* Value columns */}
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-2">
              Columns to Import
            </label>
            <div className="space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar">
              {columns.filter(c => c !== keyColumn).map(col => {
                const checked = selectedCols.includes(col);
                return (
                  <button
                    key={col}
                    onClick={() => toggleCol(col)}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 border border-slate-700/50 transition-all text-left"
                  >
                    {checked
                      ? <CheckSquare size={14} className="text-primary flex-shrink-0" />
                      : <Square size={14} className="text-slate-400 flex-shrink-0" />}
                    <span className="text-sm text-white font-mono">{col}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <button
            onClick={doImport}
            disabled={importing || selectedCols.length === 0}
            className="w-full btn btn-primary flex items-center justify-center gap-2"
          >
            {importing ? <Spinner /> : <Plus size={15} />}
            Import {selectedCols.length} Column{selectedCols.length !== 1 ? 's' : ''}
          </button>
        </>
      )}
      </>
      )}
      
      {mode === 'map' && (
        <div className="space-y-4">
          <p className="text-sm text-textMuted leading-relaxed">
            Give names to the groups in an existing column. For example, pick the sample column and write which condition each sample belongs to, or pick clusters and write a cell type for each.
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="meta-source" className="block text-xs font-medium text-textMuted mb-1.5">
                Start from
              </label>
              <select
                id="meta-source"
                value={sourceCol}
                onChange={e => setSourceCol(e.target.value)}
                className="w-full bg-surface border border-border rounded-lg px-3 py-2 text-sm text-text focus:outline-none focus:border-primary"
              >
                <option value="">Choose a column</option>
                {(info?.meta_cols || []).filter(c => c.type !== 'numeric').map(c => (
                  <option key={c.name} value={c.name}>{friendlyColumnName(c.name) || c.name} ({c.n_unique} {Number(c.n_unique) === 1 ? 'group' : 'groups'})</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="meta-new-name" className="block text-xs font-medium text-textMuted mb-1.5">
                Name of the new column
              </label>
              <input
                type="text"
                value={newCol}
                onChange={e => setNewCol(e.target.value)}
                id="meta-new-name"
                placeholder="e.g. condition or cell_type"
                className="w-full bg-surface border border-border rounded-lg px-3 py-2 text-sm text-text focus:outline-none focus:border-primary"
              />
            </div>
          </div>

          {sourceCol && (
            <div>
              <p className="block text-xs font-medium text-textMuted mb-1.5">
                Name for each group (groups left blank get no name)
              </p>
              {loadingVals ? (
                <div className="flex justify-center py-4"><Spinner /></div>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto custom-scrollbar pr-1">
                  {sourceVals.map(({ value, count }) => (
                    <div key={value} className="flex items-center gap-3 bg-surface p-2 rounded-lg border border-border">
                      <div className="w-1/2 flex items-center justify-between gap-2 px-2">
                        <span className="text-sm text-text truncate" title={value}>{value}</span>
                        <span className="shrink-0 text-xs text-textMuted">{count?.toLocaleString()} {count === 1 ? 'cell' : 'cells'}</span>
                      </div>
                      <div className="text-textMuted" aria-hidden="true">→</div>
                      <input
                        type="text"
                        value={mapping[value] ?? ''}
                        onChange={e => setMapping({ ...mapping, [value]: e.target.value })}
                        aria-label={`Name for ${value}`}
                        placeholder="Name"
                        className="flex-1 bg-surface border border-border rounded-md px-2 py-1.5 text-sm text-text focus:outline-none focus:border-primary"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <button
            onClick={doMap}
            disabled={mappingSubmitting || !sourceCol || !newCol.trim()}
            className="w-full btn btn-primary flex items-center justify-center gap-2"
          >
            {mappingSubmitting ? <Spinner /> : <Plus size={15} />}
            Add column
          </button>
        </div>
      )}

      {result && (
        <div className="flex items-start gap-2 text-emerald-400 text-xs bg-emerald-900/20 border border-emerald-900/40 rounded-lg p-3">
          <Check size={14} className="flex-shrink-0 mt-0.5" />
          <div>
            <div className="font-bold">{result.message}</div>
            <div className="text-emerald-400 mt-0.5">
              {result.added_columns ? `Added: ${result.added_columns.join(', ')}` : `${result.mapped_cells?.toLocaleString()} cells mapped.`}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SubsetTab({ info, obj, onSubsetCreated, parentSessionPath, workspaceObjects, callApi }) {
  const [column, setColumn] = useState('');
  const [valuesData, setValuesData] = useState([]);
  const [selected, setSelected] = useState([]);
  const [newName, setNewName] = useState('Subset');
  const [subsetting, setSubsetting] = useState(false);
  const [savingParent] = useState(false);
  const [error, setError] = useState(null);
  const [loadingVals, setLoadingVals] = useState(false);

  // Fetch values when column changes
  useEffect(() => {
    if (!column) { setValuesData([]); setSelected([]); return; }
    setLoadingVals(true);
    callApi(`/meta-values?column=${encodeURIComponent(column)}`)
      .then(data => {
        setValuesData(data.values || []);
        setSelected([]);
        setLoadingVals(false);
      })
      .catch(() => setLoadingVals(false));
  }, [column, callApi]);

  const toggleValue = (v) => {
    setSelected(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v]);
  };

  const doSubset = async () => {
    if (!column || selected.length === 0) return;
    
    const finalName = newName.trim();
    if (!finalName) {
      setError('Please provide a name for the new object.');
      return;
    }
    
    const existingNames = workspaceObjects.filter(o => o.projectId === obj.projectId).map(o => o.name);
    if (existingNames.includes(finalName)) {
      setError(`An object named "${finalName}" already exists in this project. Please choose a different name.`);
      return;
    }
    
    setSubsetting(true);
    setError(null);

    // ── Non-destructive Subsetting ────────────────────────────────
    // Subsetting updates private live R state only. The parent App callback
    // records the resulting child as DB-backed analysis-object metadata.
    try {
      const data = await callApi('/subset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          column,
          values: selected.join(','),
          new_name: newName,
        }),
      }, { useCache: false });
      if (data.error) throw responseError(data);
      onSubsetCreated?.(data, newName);
    } catch (e) {
      setError(publicErrorMessage(e));
      setSubsetting(false);
    }
  };

  const catCols = (info.meta_cols || []).filter(c => c.type !== 'numeric');
  const selectedCells = valuesData
    .filter(v => selected.includes(v.value))
    .reduce((sum, v) => sum + (v.count || 0), 0);

  const isWorking = subsetting || savingParent;

  return (
    <div className="space-y-5">
      <div className="bg-amber-900/20 border border-amber-700/40 rounded-xl p-3 text-xs text-amber-400 leading-relaxed">
        <strong>Standard practice:</strong> subsetting creates a new child analysis in your workspace.
        QC metrics are preserved (per-cell). Re-run from <strong>Normalization</strong> onward on the subset.
        {parentSessionPath && (
          <span className="block mt-1 text-amber-600">The parent object will be saved to disk before subsetting so you can restore it later.</span>
        )}
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1.5">
          Subset by Column
        </label>
        <select
          value={column}
          onChange={e => setColumn(e.target.value)}
          className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-primary"
        >
          <option value="">— pick a column —</option>
          {catCols.map(c => <option key={c.name} value={c.name}>{c.name} ({c.n_unique} unique)</option>)}
        </select>
      </div>

      {column && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-slate-400">
              Select Values
            </label>
            {selected.length > 0 && (
              <span className="text-xs text-primary font-bold">
                ~{selectedCells.toLocaleString()} cells
              </span>
            )}
          </div>
          {loadingVals ? (
            <div className="flex justify-center py-4"><Spinner /></div>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar">
              {valuesData.map(({ value, count }) => {
                const checked = selected.includes(value);
                const pct = info.n_cells ? Math.round((count / info.n_cells) * 100) : 0;
                return (
                  <button
                    key={value}
                    onClick={() => toggleValue(value)}
                    className={`w-full flex items-center gap-2 px-3 py-2.5 rounded-lg border transition-all text-left ${
                      checked
                        ? 'bg-primary/10 border-primary/40 text-white'
                        : 'bg-slate-800/60 border-slate-700/50 hover:border-slate-600'
                    }`}
                  >
                    {checked
                      ? <CheckSquare size={14} className="text-primary flex-shrink-0" />
                      : <Square size={14} className="text-slate-400 flex-shrink-0" />}
                    <span className="flex-1 text-sm font-mono text-white">{value}</span>
                    <div className="flex items-center gap-2 text-xs">
                      <div className="w-16 h-1.5 bg-slate-700 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-primary/60 rounded-full"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-slate-400 w-12 text-right">
                        {count?.toLocaleString()}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1.5">
          New analysis name
        </label>
        <input
          type="text"
          value={newName}
          onChange={e => setNewName(e.target.value)}
          className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-primary"
          placeholder="Subset"
        />
      </div>

      {error && (
        <div className="flex items-start gap-2 text-red-400 text-xs bg-red-900/20 border border-red-900/40 rounded-lg p-3">
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
          {error}
        </div>
      )}

      <button
        onClick={doSubset}
        disabled={isWorking || selected.length === 0 || !column}
        className="w-full btn btn-primary flex items-center justify-center gap-2"
      >
        {savingParent ? (
          <><Spinner /> Saving parent…</>
        ) : subsetting ? (
          <><Spinner /> Creating subset…</>
        ) : (
          <><Scissors size={15} /> Create subset analysis ({selected.length} value{selected.length !== 1 ? 's' : ''})</>
        )}
      </button>
    </div>
  );
}

// ── Main panel ─────────────────────────────────────────────────────

const TABS = [
  { id: 'overview',  label: 'Overview',     icon: <Database size={13} /> },
  { id: 'metadata',  label: 'Cell information', icon: <Tag size={13} /> },
  { id: 'add-meta',  label: 'Add labels', icon: <Plus size={13} /> },
  { id: 'subset',    label: 'Subset',       icon: <Scissors size={13} /> },
];

export default function Inspect({
  obj,
  globalTab, labelRequest,
  onSubsetCreated,
  onMetaAdded,
  parentSessionPath,
  workspaceObjects = [],
  callApi,
  deploymentPolicy = {},
  liveUnavailable = false,
  liveReopening = false,
  uploadedOnly = false,
  setActiveTab: setGlobalTab,
}) {
  const [activeTab, setActiveTab] = useState('overview');
  useEffect(() => {
    if (labelRequest) setActiveTab('add-meta');
  }, [labelRequest]);
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const legacyLiveMutationToolsEnabled = deploymentPolicy.legacyLiveMutationToolsEnabled === true;
  const visibleTabs = TABS.filter((tab) => legacyLiveMutationToolsEnabled || tab.id !== 'subset');

  const fetchInfo = useCallback(() => {
    setLoading(true);
    setError(null);
    callApi('/object-info', {}, { useCache: false })
      .then(data => {
        if (data.error) setError(publicErrorMessage(data.error));
        else setInfo(data);
        setLoading(false);
      })
      .catch(e => { setError(publicErrorMessage(e)); setLoading(false); });
  }, [callApi]);

  useEffect(() => {
    if (globalTab === 'inspect' && !liveUnavailable && !liveReopening && !uploadedOnly) {
      fetchInfo();
    }
  }, [obj?.id, globalTab, fetchInfo, liveUnavailable, liveReopening, uploadedOnly]); // Re-fetch if object changes or tab is opened

  if (!obj) {
    return (
      <div className="flex-1 w-full h-full flex flex-col items-center justify-center bg-background">
        <Database size={40} className="text-slate-400 mb-4 opacity-50" />
        <h4 className="text-text font-bold mb-2">No dataset selected</h4>
        <p className="text-sm text-textMuted text-center max-w-sm">
          Select a dataset in the workspace to inspect its contents.
        </p>
      </div>
    );
  }

  if (liveUnavailable || liveReopening || uploadedOnly) {
    return <LiveUnavailable reopening={liveReopening} uploadedOnly={uploadedOnly} onOpenTab={setGlobalTab} />;
  }

  return (
    <div className="flex-1 w-full h-full flex flex-col bg-background overflow-hidden relative">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border bg-surface px-4 pt-6 pb-4 sm:px-8 sm:pt-8">
          <div className="min-w-0">
            <h2 className="page-title break-words">
              Inspect
            </h2>
            {(loading || !info) && <p className="mt-1 text-sm text-textMuted">{loading ? 'Loading…' : 'Details unavailable'}</p>}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={fetchInfo}
              className="btn btn-secondary flex items-center gap-2 text-sm"
              title="Refresh"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex overflow-x-auto custom-scrollbar border-b border-border px-2 sm:px-6" role="group" aria-label="Analysis detail views">
          {visibleTabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              aria-pressed={activeTab === tab.id}
              className={`flex shrink-0 whitespace-nowrap items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab.id
                  ? 'border-primary text-text'
                  : 'border-transparent text-textMuted hover:text-text'
              }`}
            >
              {tab.icon} {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-8">
          <div className="max-w-4xl mx-auto">
            {loading && !info && (
              <div className="flex flex-col items-center justify-center h-40 gap-3">
                <Spinner />
                <p className="text-xs text-slate-400">Fetching object info…</p>
              </div>
            )}

            {!loading && error && (
              <div className="flex items-start gap-2 text-red-400 text-sm bg-red-900/20 border border-red-900/40 rounded-xl p-4">
                <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                {error}
              </div>
            )}

            {!error && info && (
              <>
                {activeTab === 'overview'  && <OverviewTab info={info} />}
                {activeTab === 'metadata'  && <MetadataTab info={info} />}
                {activeTab === 'add-meta' && <AddMetadataTab info={info} onMetaAdded={() => { onMetaAdded?.(); fetchInfo(); }} callApi={callApi} legacyLiveMutationToolsEnabled={legacyLiveMutationToolsEnabled} />}
                {activeTab === 'subset' && legacyLiveMutationToolsEnabled && <SubsetTab info={info} obj={obj} onSubsetCreated={onSubsetCreated} parentSessionPath={parentSessionPath} workspaceObjects={workspaceObjects} callApi={callApi} />}
              </>
            )}
          </div>
        </div>
      </div>
  );
}
