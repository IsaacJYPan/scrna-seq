import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { publicErrorMessage } from '../publicError';

// A result table of an approved agent run (marker genes, enrichment, …), one
// page at a time, for the sponsor reviewing the run. Marker tables can be
// narrowed to one cluster and sorted by effect size or adjusted p-value.

const PAGE = 25;
const SORTS = {
  deg_markers: [
    { value: 'avg_log2FC', label: 'Largest log2 fold change' },
    { value: 'p_val_adj:asc', label: 'Smallest adjusted p-value' },
  ],
  condition_de_results: [
    { value: 'log_fc', label: 'Largest log fold change' },
    { value: 'fdr:asc', label: 'Smallest FDR' },
  ],
};
const GROUP_LABEL = { deg_markers: 'Cluster', condition_de_results: 'Cell type' };

function cell(value) {
  if (value === null || value === undefined) return '';
  const n = Number(value);
  if (value !== '' && Number.isFinite(n) && !Number.isInteger(n)) return Math.abs(n) < 0.001 && n !== 0 ? n.toExponential(2) : n.toFixed(3);
  return String(value);
}

export default function AgentRunTable({ api, projectId, runId }) {
  const [group, setGroup] = useState('');
  const [sort, setSort] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    setError(null);
    api.agentRunTable(projectId, runId, { offset, limit: PAGE, group: group || undefined, sort: sort || undefined })
      .then((result) => { if (live) setPage(result); })
      .catch((failure) => { if (live) setError(publicErrorMessage(failure, 'The table could not be loaded.')); });
    return () => { live = false; };
  }, [api, projectId, runId, offset, group, sort]);

  if (error) return <p role="alert" className="text-xs text-danger">{error}</p>;
  if (!page) return <Loader2 size={14} className="animate-spin text-textMuted" aria-label="Loading table" />;
  const sorts = SORTS[page.type] || [];
  const groupLabel = GROUP_LABEL[page.type];
  return (
    <div className="space-y-2" aria-label="Result table">
      <div className="flex flex-wrap items-center gap-3 text-xs text-textMuted">
        {groupLabel && page.groups?.length > 0 && (
          <label>{groupLabel}
            <select aria-label={groupLabel} value={group} onChange={(e) => { setGroup(e.target.value); setOffset(0); }} className="ml-2 rounded border border-border bg-background px-2 py-1 text-text">
              <option value="">All</option>
              {page.groups.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
        )}
        {sorts.length > 0 && (
          <label>Sort
            <select aria-label="Sort" value={sort} onChange={(e) => { setSort(e.target.value); setOffset(0); }} className="ml-2 rounded border border-border bg-background px-2 py-1 text-text">
              <option value="">As saved</option>
              {sorts.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
        )}
        <span>Rows {page.rows.length ? offset + 1 : 0}–{offset + page.rows.length}{page.totalRows !== undefined ? ` of ${page.totalRows}` : ''}</span>
        <span className="ml-auto flex gap-2">
          <button type="button" className="btn btn-secondary text-xs" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
          <button type="button" className="btn btn-secondary text-xs" disabled={!page.hasMore} onClick={() => setOffset(offset + PAGE)}>Next</button>
        </span>
      </div>
      <div className="max-h-[420px] overflow-auto rounded border border-border">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-surface text-textMuted">
            <tr>{page.columns.map((c) => <th key={c} className="whitespace-nowrap px-2 py-1">{c}</th>)}</tr>
          </thead>
          <tbody>
            {page.rows.map((row, i) => (
              <tr key={`${offset}:${i}`} className="border-t border-border">
                {row.map((value, j) => <td key={j} className="whitespace-nowrap px-2 py-1 font-mono text-text">{cell(value)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
