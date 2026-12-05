import React, { useEffect, useMemo, useState } from 'react';
import { readWhileBusy } from '../hooks/useObjectInfo';

// The usual way to describe a study: one metadata column says which
// condition each cell came from, another which sample. Everything the
// comparison needs (conditions, samples, which cells belong to which sample)
// is read from those two columns.

const SAMPLE_HINT = /^(sample|sample_id|sampleid|sample_name|orig\.ident|donor|patient|individual|replicate|library|section)$/i;
const CONDITION_HINT = /^(condition|treatment|group|status|disease|genotype|stim|stimulation|timepoint|time)$/i;

export function guessColumn(columns, pattern, exclude = '') {
  return columns.find(name => name !== exclude && pattern.test(name)) || '';
}

// One row per sample: its condition (the most common one among its cells),
// how many cells it has, and whether its cells span more than one condition.
export function sampleRowsFrom(response) {
  const values = Array.isArray(response?.values) ? response.values : [];
  return values
    .filter(row => row && row.value !== undefined && row.value !== null && String(row.value) !== '')
    .map(row => ({
      name: String(row.value),
      conditionName: row.label ? String(row.label) : '',
      cells: Number(row.count) || 0,
      mixed: Number(row.label_count) > 1,
    }));
}

export default function StudyColumnsSetup({ columns, callApi, objectKey, disabled, busy, onApply, appliedColumn }) {
  const [conditionColumn, setConditionColumn] = useState('');
  const [sampleColumn, setSampleColumn] = useState('');
  const [rows, setRows] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Suggest likely columns once the analysis's columns are known.
  useEffect(() => {
    setConditionColumn(previous => (previous && columns.includes(previous) ? previous : guessColumn(columns, CONDITION_HINT)));
  }, [columns]);
  useEffect(() => {
    setSampleColumn(previous => (previous && columns.includes(previous) && previous !== conditionColumn
      ? previous
      : (appliedColumn && columns.includes(appliedColumn) && appliedColumn !== conditionColumn
        ? appliedColumn
        : guessColumn(columns, SAMPLE_HINT, conditionColumn))));
  }, [appliedColumn, columns, conditionColumn]);

  useEffect(() => {
    setRows(null);
    setLoadError('');
    if (!conditionColumn || !sampleColumn || conditionColumn === sampleColumn || typeof callApi !== 'function') return undefined;
    let alive = true;
    const path = `/meta-values?column=${encodeURIComponent(sampleColumn)}&by=${encodeURIComponent(conditionColumn)}`;
    readWhileBusy(callApi, path, () => alive, {}, { useCache: false })
      .then(response => {
        if (!alive) return;
        if (!response || response.error) {
          setLoadError('These columns could not be read from the open analysis.');
          return;
        }
        setRows(sampleRowsFrom(response));
        setTruncated(Boolean(response.truncated));
      })
      .catch(() => { if (alive) setLoadError('These columns could not be read from the open analysis.'); });
    return () => { alive = false; };
  }, [callApi, conditionColumn, sampleColumn, objectKey]);

  const conditionCount = useMemo(
    () => new Set((rows || []).map(row => row.conditionName).filter(Boolean)).size,
    [rows]
  );
  const mixed = (rows || []).filter(row => row.mixed);
  const unlabelled = (rows || []).filter(row => !row.conditionName);
  const usable = rows && rows.length > 0 && !truncated && unlabelled.length === 0;
  const fewSamples = rows && conditionCount >= 2 && rows.length < conditionCount * 2;

  const select = (label, value, onChange, exclude, hint) => (
    <label className="block min-w-0 space-y-1 text-sm">
      <span className="font-medium">{label}</span>
      <select className="input w-full" value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
        <option value="">Choose a column…</option>
        {columns.filter(name => name !== exclude).map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      {hint && <span className="block text-xs text-textMuted">{hint}</span>}
    </label>
  );

  return (
    <section className="card min-w-0 space-y-4 p-4" aria-label="Samples and conditions">
      <div>
        <h2 className="font-semibold">1. Samples and conditions</h2>
        <p className="mt-1 text-sm text-textMuted">Pick the metadata columns that say which condition and which sample each cell came from.</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {select('Condition column', conditionColumn, setConditionColumn, '', 'e.g. treated / control')}
        {select('Sample column', sampleColumn, setSampleColumn, conditionColumn, 'One value per biological sample or replicate')}
      </div>

      {loadError && <p className="text-sm text-danger" role="alert">{loadError}</p>}
      {conditionColumn && sampleColumn && !rows && !loadError && <p className="text-sm text-textMuted">Reading samples…</p>}

      {rows && (
        <div className="space-y-3">
          <p className="text-sm">
            {rows.length} sample{rows.length === 1 ? '' : 's'} in {conditionCount} condition{conditionCount === 1 ? '' : 's'}.
          </p>
          <div className="max-h-64 overflow-auto rounded border border-border">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-surface text-xs text-textMuted">
                <tr><th className="px-3 py-2 font-medium">Sample</th><th className="px-3 py-2 font-medium">Condition</th><th className="px-3 py-2 text-right font-medium">Cells</th></tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.name} className="border-t border-border">
                    <td className="px-3 py-1.5">{row.name}</td>
                    <td className={`px-3 py-1.5 ${row.mixed || !row.conditionName ? 'text-amber-700 dark:text-amber-300' : ''}`}>
                      {row.conditionName || 'none'}{row.mixed ? ' (mixed)' : ''}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{row.cells.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {mixed.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-300">
              {mixed.length === 1 ? `Sample ${mixed[0].name} has` : `${mixed.length} samples have`} cells from more than one condition; each is counted under its most common condition. A sample column usually has one condition per sample.
            </p>
          )}
          {unlabelled.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-300">Some samples have no condition value; fill the condition column or choose another.</p>
          )}
          {truncated && <p className="text-sm text-amber-700 dark:text-amber-300">This column has too many values to be a sample column.</p>}
          {conditionCount < 2 && <p className="text-sm text-amber-700 dark:text-amber-300">A comparison needs at least two conditions.</p>}
          {fewSamples && (
            <p className="text-sm text-textMuted">With fewer than two samples per condition, a comparison has no replicates to estimate variation from.</p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {appliedColumn === sampleColumn ? (
              <span className="text-sm text-textMuted">Saved. Cells are mapped to samples by {sampleColumn}.</span>
            ) : <button
              type="button"
              className="btn btn-primary text-sm"
              disabled={disabled || !!busy || !usable}
              onClick={() => onApply({ sampleColumn, conditionColumn, samples: rows.map(row => ({ name: row.name, conditionName: row.conditionName })) })}
            >
              {busy === 'import-samples' ? 'Saving…' : 'Use these samples'}
            </button>}
          </div>
        </div>
      )}
    </section>
  );
}
