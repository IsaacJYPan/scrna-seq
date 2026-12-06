import React, { useEffect, useMemo, useState } from 'react';
import { readWhileBusy } from '../hooks/useObjectInfo';

// The usual way to describe a study: one metadata column says which
// condition each cell came from, another which sample. Everything the
// comparison needs (conditions, samples, which cells belong to which sample)
// is read from those two columns.

const SAMPLE_HINT = /^(sample|sample_id|sampleid|sample_name|orig\.ident|donor|patient|individual|replicate|library|section)$/i;
// Chosen in the condition select when no column records the condition:
// each sample is then given its condition by hand.
export const BY_SAMPLE = '__by_sample__';
const CONDITION_HINT = /^(condition|treatment|group|status|disease|genotype|stim|stimulation|timepoint|time)$/i;

export function guessColumn(columns, pattern, exclude = '') {
  return columns.find(name => name !== exclude && pattern.test(name)) || '';
}

// Seurat records each cell's sample in orig.ident, so it is the usual
// sample column. A one-valued orig.ident (the "SeuratProject" default)
// says nothing, so a more specific column wins then.
export function guessSampleColumn(columns, levelsByColumn = {}, exclude = '') {
  const origIdent = columns.find(name => name === 'orig.ident' && name !== exclude);
  if (origIdent && (levelsByColumn[origIdent] ?? 2) >= 2) return origIdent;
  const multi = columns.find(name => name !== exclude && SAMPLE_HINT.test(name) && (levelsByColumn[name] ?? 2) >= 2);
  return multi || origIdent || guessColumn(columns, SAMPLE_HINT, exclude);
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

export default function StudyColumnsSetup({
  columns,
  sampleColumns = columns,
  levelsByColumn = {},
  savedConditionBySample = {},
  callApi,
  objectKey,
  disabled,
  busy,
  onApply,
  appliedColumn,
}) {
  const [conditionColumn, setConditionColumn] = useState('');
  const [sampleColumn, setSampleColumn] = useState('');
  const [rows, setRows] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [typed, setTyped] = useState({});
  const [batchColumn, setBatchColumn] = useState('');
  const [donorColumn, setDonorColumn] = useState('');
  const [extra, setExtra] = useState({});
  const bySample = conditionColumn === BY_SAMPLE;

  // Suggest likely columns once the analysis's columns are known. With no
  // condition-like column, conditions are assigned per sample.
  useEffect(() => {
    setConditionColumn(previous => (previous && (previous === BY_SAMPLE || columns.includes(previous))
      ? previous
      : (guessColumn(columns, CONDITION_HINT) || BY_SAMPLE)));
  }, [columns]);
  useEffect(() => {
    setSampleColumn(previous => (previous && sampleColumns.includes(previous) && previous !== conditionColumn
      ? previous
      : (appliedColumn && sampleColumns.includes(appliedColumn) && appliedColumn !== conditionColumn
        ? appliedColumn
        : guessSampleColumn(sampleColumns, levelsByColumn, conditionColumn))));
  }, [appliedColumn, sampleColumns, conditionColumn, levelsByColumn]);

  useEffect(() => {
    setRows(null);
    setLoadError('');
    if (!conditionColumn || !sampleColumn || conditionColumn === sampleColumn || typeof callApi !== 'function') return undefined;
    let alive = true;
    const path = bySample
      ? `/meta-values?column=${encodeURIComponent(sampleColumn)}`
      : `/meta-values?column=${encodeURIComponent(sampleColumn)}&by=${encodeURIComponent(conditionColumn)}`;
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
  }, [bySample, callApi, conditionColumn, sampleColumn, objectKey]);

  // Optional per-sample batch and donor, read the same way as the condition.
  useEffect(() => {
    setExtra({});
    const wanted = [['batch', batchColumn], ['donorCode', donorColumn]].filter(([, column]) => column && column !== sampleColumn);
    if (!sampleColumn || !wanted.length || typeof callApi !== 'function') return undefined;
    let alive = true;
    Promise.all(wanted.map(([field, column]) => readWhileBusy(
      callApi,
      `/meta-values?column=${encodeURIComponent(sampleColumn)}&by=${encodeURIComponent(column)}`,
      () => alive, {}, { useCache: false }
    ).then(response => [field, Object.fromEntries(sampleRowsFrom(response).map(row => [row.name, row]))])))
      .then(entries => { if (alive) setExtra(Object.fromEntries(entries)); })
      .catch(() => { if (alive) setLoadError('The batch or donor column could not be read.'); });
    return () => { alive = false; };
  }, [batchColumn, callApi, donorColumn, objectKey, sampleColumn]);

  // In by-sample mode a row's condition is what was typed, else what was
  // saved for that sample before.
  const shown = useMemo(() => (rows || []).map(row => {
    const base = bySample
      ? { ...row, conditionName: (typed[row.name] ?? savedConditionBySample[row.name] ?? '').trim(), mixed: false }
      : row;
    return {
      ...base,
      batch: extra.batch?.[row.name]?.conditionName || '',
      donorCode: extra.donorCode?.[row.name]?.conditionName || '',
    };
  }), [bySample, extra, rows, savedConditionBySample, typed]);
  const mixedExtra = shown.filter(row => extra.batch?.[row.name]?.mixed || extra.donorCode?.[row.name]?.mixed);
  const conditionNames = useMemo(
    () => [...new Set(shown.map(row => row.conditionName).filter(Boolean))],
    [shown]
  );
  const conditionCount = conditionNames.length;
  const mixed = shown.filter(row => row.mixed);
  const unlabelled = shown.filter(row => !row.conditionName);
  const usable = rows && rows.length > 0 && !truncated && unlabelled.length === 0;
  const fewSamples = rows && conditionCount >= 2 && rows.length < conditionCount * 2;
  const savedAlready = appliedColumn === sampleColumn
    && (!bySample || shown.every(row => (savedConditionBySample[row.name] || '') === row.conditionName));
  const listId = `conditions-${String(objectKey || 'object').replace(/[^A-Za-z0-9_-]/g, '')}`;

  const select = (label, value, onChange, options, hint, leading = null, replacePlaceholder = false) => (
    <label className="block min-w-0 space-y-1 text-sm">
      <span className="font-medium">{label}</span>
      <select className="input w-full" value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
        {!replacePlaceholder && <option value="">Choose a column…</option>}
        {leading}
        {options.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      {hint && <span className="block text-xs text-textMuted">{hint}</span>}
    </label>
  );

  return (
    <section className="card min-w-0 space-y-4 p-4" aria-label="Samples and conditions">
      <div>
        <h2 className="font-semibold">1. Samples and conditions</h2>
        <p className="mt-1 text-sm text-textMuted">Pick the metadata column that says which sample each cell came from, and where its condition is recorded.</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {select('Sample column', sampleColumn, setSampleColumn, sampleColumns.filter(name => name !== conditionColumn),
          'One value per biological sample or replicate (Seurat: orig.ident)')}
        {select('Condition', conditionColumn, setConditionColumn, columns.filter(name => name !== sampleColumn),
          bySample ? 'Type each sample’s condition in the table below' : 'e.g. treated / control',
          <option value={BY_SAMPLE}>No column: assign per sample</option>)}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-textMuted">Advanced: batch and donor</summary>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {select('Batch column', batchColumn, setBatchColumn, columns.filter(name => name !== sampleColumn),
            'Optional. Lets a comparison adjust for batch (~ batch + condition).', <option value="">None</option>, true)}
          {select('Donor column', donorColumn, setDonorColumn, sampleColumns.filter(name => name !== sampleColumn),
            'Optional. Needed for donor-level or paired comparisons.', <option value="">None</option>, true)}
        </div>
        <p className="mt-2 text-xs text-textMuted">Read when the samples are first saved; saved samples keep their values.</p>
      </details>

      {loadError && <p className="text-sm text-danger" role="alert">{loadError}</p>}
      {conditionColumn && sampleColumn && !rows && !loadError && <p className="text-sm text-textMuted">Reading samples…</p>}

      {rows && (
        <div className="space-y-3">
          <p className="text-sm">
            {rows.length} sample{rows.length === 1 ? '' : 's'}{bySample && conditionCount === 0 ? '' : ` in ${conditionCount} condition${conditionCount === 1 ? '' : 's'}`}.
          </p>
          <div className="max-h-72 overflow-auto rounded border border-border">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-surface text-xs text-textMuted">
                <tr>
                  <th className="px-3 py-2 font-medium">Sample</th>
                  <th className="px-3 py-2 font-medium">Condition</th>
                  {batchColumn && <th className="px-3 py-2 font-medium">Batch</th>}
                  {donorColumn && <th className="px-3 py-2 font-medium">Donor</th>}
                  <th className="px-3 py-2 text-right font-medium">Cells</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(row => (
                  <tr key={row.name} className="border-t border-border">
                    <td className="px-3 py-1.5">{row.name}</td>
                    {bySample ? (
                      <td className="px-3 py-1">
                        <input
                          className="input w-full py-1 text-sm"
                          list={listId}
                          aria-label={`Condition for ${row.name}`}
                          placeholder="e.g. control"
                          value={typed[row.name] ?? savedConditionBySample[row.name] ?? ''}
                          onChange={event => setTyped(previous => ({ ...previous, [row.name]: event.target.value }))}
                          disabled={disabled}
                          maxLength={80}
                        />
                      </td>
                    ) : (
                      <td className={`px-3 py-1.5 ${row.mixed || !row.conditionName ? 'text-amber-700 dark:text-amber-300' : ''}`}>
                        {row.conditionName || 'none'}{row.mixed ? ' (mixed)' : ''}
                      </td>
                    )}
                    {batchColumn && <td className="px-3 py-1.5">{row.batch || '–'}</td>}
                    {donorColumn && <td className="px-3 py-1.5">{row.donorCode || '–'}</td>}
                    <td className="px-3 py-1.5 text-right tabular-nums">{row.cells.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {bySample && <datalist id={listId}>{conditionNames.map(name => <option key={name} value={name} />)}</datalist>}
          </div>
          {rows.length === 1 && (
            <p className="text-sm text-amber-700 dark:text-amber-300">
              {sampleColumn} has a single value, so every cell counts as one sample. Choose the column that tells samples apart, if there is one.
            </p>
          )}
          {mixed.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-300">
              {mixed.length === 1 ? `Sample ${mixed[0].name} has` : `${mixed.length} samples have`} cells from more than one condition; each is counted under its most common condition. A sample column usually has one condition per sample.
            </p>
          )}
          {mixedExtra.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-300">
              Some samples span more than one batch or donor; each takes its most common value.
            </p>
          )}
          {!bySample && unlabelled.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-300">Some samples have no condition value; fill the condition column or choose another.</p>
          )}
          {truncated && <p className="text-sm text-amber-700 dark:text-amber-300">This column has too many values to be a sample column.</p>}
          {rows.length > 1 && conditionCount < 2 && !(bySample && unlabelled.length) && (
            <p className="text-sm text-amber-700 dark:text-amber-300">A comparison needs at least two conditions.</p>
          )}
          {fewSamples && (
            <p className="text-sm text-textMuted">With fewer than two samples per condition, a comparison has no replicates to estimate variation from.</p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {savedAlready ? (
              <span className="text-sm text-textMuted">Saved. Cells are mapped to samples by {sampleColumn}.</span>
            ) : <button
              type="button"
              className="btn btn-primary text-sm"
              disabled={disabled || !!busy || !usable}
              onClick={() => onApply({
                sampleColumn,
                conditionColumn: bySample ? '' : conditionColumn,
                samples: shown.map(row => ({
                  name: row.name,
                  conditionName: row.conditionName,
                  ...(row.batch ? { batch: row.batch } : {}),
                  ...(row.donorCode ? { donorCode: row.donorCode } : {}),
                })),
              })}
            >
              {busy === 'import-samples' ? 'Saving…' : 'Use these samples'}
            </button>}
            {bySample && unlabelled.length > 0 && (
              <span className="text-xs text-textMuted">{unlabelled.length} sample{unlabelled.length === 1 ? ' still needs' : 's still need'} a condition.</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
