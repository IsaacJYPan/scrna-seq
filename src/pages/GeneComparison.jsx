import React, { useMemo, useState } from 'react';
import { readWhileBusy } from '../hooks/useObjectInfo';

// Each response can be sampled independently. Never join two vectors by position.
export function groupExpression(data) {
  const values = [].concat(data?.expression ?? []);
  const groups = [].concat(data?.clusters ?? []);
  const rows = new Map();
  if (values.length !== groups.length) return rows;
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) return;
    const group = String(groups[index] ?? '') || 'Unassigned';
    const row = rows.get(group) || { count: 0, sum: 0, positive: 0 };
    row.count++;
    row.sum += value;
    if (value > 0) row.positive++;
    rows.set(group, row);
  });
  for (const row of rows.values()) row.mean = row.sum / row.count;
  return rows;
}

const display = value => Number.isFinite(value) ? Number(value.toPrecision(4)).toString() : '—';

export default function GeneComparison({ data, gene, callApi }) {
  const [symbol, setSymbol] = useState('');
  const [reference, setReference] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const rows = useMemo(() => groupExpression(data), [data]);
  const other = useMemo(() => groupExpression(reference), [reference]);
  async function compare(event) {
    event.preventDefault();
    const requested = symbol.trim();
    if (!requested || busy) return;
    setBusy(true);
    setError(false);
    setReference(null);
    try {
      const result = requested === gene ? { ...data, gene } : await readWhileBusy(callApi, '/gene-expression?gene=' + encodeURIComponent(requested), undefined, {}, { useCache: false });
      if (result?.error || result?.gene !== requested || !groupExpression(result).size) throw new Error();
      setReference(result);
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  if (!rows.size) return null;
  return <details className="mb-3 text-xs text-text rounded border border-border bg-surface p-3">
    <summary className="font-medium cursor-pointer">Group statistics and gene ratios</summary>
    <form onSubmit={compare} className="flex flex-wrap items-center gap-2 my-3">
      <label>Mean {gene} ÷ mean <input aria-label="Denominator gene" className="input w-32" placeholder="Gene symbol" maxLength={80}
        value={symbol} disabled={busy} onChange={e => { setSymbol(e.target.value); setReference(null); setError(false); }} /></label>
      <button disabled={!symbol.trim() || busy} className="btn btn-secondary">{busy ? 'Loading…' : 'Compare means'}</button>
    </form>
    {error && <p role="alert">Could not compare genes. Check the exact symbol and try again.</p>}
    <p>Means include zeros on the plotted expression scale. {reference && 'Ratios divide group means. A dash indicates missing data or a zero denominator.'}</p>
    {(data.sampled || reference?.sampled) && <p>Based on sampled cells. Samples may differ between genes.</p>}
    <div className="overflow-auto max-h-60 mt-2">
      <table className="w-full text-right whitespace-nowrap">
        <thead><tr><th className="text-left">Group</th><th>Cells</th><th>{gene} &gt; 0</th><th>Mean {gene}</th>
          {reference && <><th>Cells ({reference.gene})</th><th>Mean {reference.gene}</th><th>Ratio</th></>}</tr></thead>
        <tbody>{Array.from(rows, ([group, row]) => {
          const ref = other.get(group);
          return <tr key={group} className="border-t border-border">
            <th className="py-1 text-left">{group}</th><td>{row.count}</td><td>{(100 * row.positive / row.count).toFixed(1)}%</td><td>{display(row.mean)}</td>
            {reference && <><td>{ref?.count ?? '—'}</td><td>{display(ref?.mean)}</td><td>{display(ref?.mean ? row.mean / ref.mean : null)}</td></>}
          </tr>;
        })}</tbody>
      </table>
    </div>
  </details>;
}
