import React from 'react';

// Study design settings that name cell metadata (a cell-type, sample or
// condition column, values of a column, or a cluster-to-label mapping) are
// offered as choices from the input result's recorded columns, so a person
// picks what exists instead of typing a name that fails at run time.

// Settings whose values come from another setting's column.
export const VALUES_FROM = {
  reference: 'condition-column',
  test: 'condition-column',
  values: 'column',
  'start-cluster': 'cluster-column',
  'end-clusters': 'cluster-column',
  mapping: 'cluster-column',
};
// Settings that take one value; the other value settings take a list.
const SINGLE_VALUE = new Set(['reference', 'test', 'start-cluster']);
// Settings that name a column the method creates, not one that exists.
const NEW_COLUMN = new Set(['label-column']);

const inputClass = 'w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text';

export function columnLevels(columns, name) {
  const column = (columns || []).find((c) => c.name === name);
  return column?.kind === 'categorical' ? column.levels || [] : [];
}

// "0=CD14 Mono;3=B" <-> { 0: 'CD14 Mono', 3: 'B' }
export function parseLabelMap(text) {
  const map = {};
  for (const pair of String(text || '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0) map[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return map;
}
// While a person types, names keep their spaces (trimming each keystroke
// would drop the space between words); trimLabelMap tidies the final value.
export function formatLabelMap(map, order) {
  return order.filter((key) => String(map[key] || '').trim()).map((key) => `${key}=${String(map[key]).replace(/^\s+/, '')}`).join(';');
}
export function trimLabelMap(text) {
  return String(text || '').split(';').map((pair) => {
    const at = pair.indexOf('=');
    return at > 0 ? `${pair.slice(0, at).trim()}=${pair.slice(at + 1).trim()}` : pair.trim();
  }).filter(Boolean).join(';');
}

// Returns null when the setting is not one this component handles, or when
// the input has no recorded columns (older results): the caller then shows
// its plain text box.
export default function StudyColumnField({ name, spec, schema, columns, fixed, setFixed }) {
  if (!columns?.length || spec?.type !== 'text') return null;
  const value = fixed[name] ?? '';
  const set = (next) => setFixed(name, next);
  const sourceParam = VALUES_FROM[name];
  const sourceColumn = sourceParam ? (fixed[sourceParam] || schema?.[sourceParam]?.default || '') : '';

  if (spec.pattern === 'column' && !NEW_COLUMN.has(name)) {
    const categorical = columns.filter((c) => c.kind === 'categorical');
    const defaultPresent = spec.default && columns.some((c) => c.name === spec.default);
    const optional = spec.default === '';
    return (
      <>
        <select aria-label={spec.label || name} value={value} onChange={(e) => set(e.target.value)} className={inputClass}>
          {optional ? <option value="">None</option>
            : defaultPresent ? <option value="">{spec.default} (default)</option>
              : <option value="">Choose a column…</option>}
          {categorical.filter((c) => c.name !== spec.default || !defaultPresent).map((c) => (
            <option key={c.name} value={c.name}>{c.name}{c.nLevels ? ` (${c.nLevels} value${c.nLevels === 1 ? '' : 's'})` : ''}</option>
          ))}
        </select>
        {!optional && !defaultPresent && !value && spec.default && (
          <span className="block text-xs font-normal text-amber-700 dark:text-amber-300">This result has no “{spec.default}” column; choose one.</span>
        )}
      </>
    );
  }

  if (spec.pattern === 'labels' && sourceParam) {
    const levels = columnLevels(columns, sourceColumn);
    if (!levels.length) return null;
    if (SINGLE_VALUE.has(name)) {
      // The test and reference conditions must differ: each list leaves out the other's choice.
      const other = { reference: 'test', test: 'reference' }[name];
      const taken = other ? (fixed[other] || schema?.[other]?.default || '') : '';
      const offered = levels.filter((l) => l !== taken);
      return (
        <select aria-label={spec.label || name} value={value} onChange={(e) => set(e.target.value)} className={inputClass}>
          <option value="">{offered.includes(spec.default) ? `${spec.default} (default)` : `Choose a value of ${sourceColumn}…`}</option>
          {offered.filter((l) => l !== spec.default).map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      );
    }
    const chosen = String(value).split(',').filter(Boolean);
    return (
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        {levels.map((l) => (
          <label key={l} className="flex items-center gap-1.5 text-sm font-normal text-text">
            <input type="checkbox" checked={chosen.includes(l)} onChange={() => set(levels.filter((x) => (x === l ? !chosen.includes(l) : chosen.includes(x))).join(','))} />{l}
          </label>
        ))}
      </span>
    );
  }

  if (spec.pattern === 'labelMap' && sourceParam) {
    const levels = columnLevels(columns, sourceColumn);
    if (!levels.length) return null;
    const map = parseLabelMap(value);
    return (
      <span className="block space-y-1">
        <span className="block text-xs font-normal text-textMuted">Name each {sourceColumn} value; values left empty follow the setting for unmapped clusters.</span>
        <span className="grid grid-cols-[minmax(3rem,auto)_1fr] items-center gap-x-2 gap-y-1">
          {levels.map((level) => (
            <React.Fragment key={level}>
              <span className="text-sm font-normal text-text">{level}</span>
              <input
                aria-label={`Name for ${sourceColumn} ${level}`}
                value={map[level] ?? ''}
                maxLength={60}
                onChange={(e) => set(formatLabelMap({ ...map, [level]: e.target.value }, levels))}
                className="rounded border border-border bg-background px-2 py-1 text-sm font-normal text-text"
              />
            </React.Fragment>
          ))}
        </span>
      </span>
    );
  }
  return null;
}
