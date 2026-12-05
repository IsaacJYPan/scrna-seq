import { useEffect, useState } from 'react';
import { isTransientComputeBusy } from '../publicError';

const BUSY_RETRIES = 8;

// Calls a read-only R endpoint, waiting out brief "compute is busy" answers.
// Resolves with the last response; stops early once isAlive() turns false.
export async function readWhileBusy(callApi, path, isAlive = () => true, ...callArgs) {
  let response;
  for (let attempt = 0; attempt <= BUSY_RETRIES; attempt += 1) {
    response = await callApi(path, ...callArgs);
    if (!isAlive() || !isTransientComputeBusy(response?.error) || attempt === BUSY_RETRIES) return response;
    await new Promise(resolve => window.setTimeout(resolve, Math.min(400 * (attempt + 1), 2500)));
    if (!isAlive()) return response;
  }
  return response;
}

// Reads the open analysis's assays and metadata columns. Opening a page often
// overlaps other reads of the live analysis, so a brief "compute is busy"
// answer is retried instead of leaving the page without the object's facts.
export function useObjectInfo({ callApi, enabled, objectKey }) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    setInfo(null);
    if (!enabled || typeof callApi !== 'function') return undefined;
    let alive = true;
    readWhileBusy(callApi, '/object-info', () => alive, {}, { useCache: false })
      .then(response => { if (alive) setInfo(response && !response.error ? response : null); })
      .catch(() => { if (alive) setInfo(null); });
    return () => { alive = false; };
  }, [callApi, enabled, objectKey]);
  return info;
}

// The assays a method accepts that the object actually has, active assay first.
export function availableAssays(info, allowed) {
  const assays = Array.isArray(info?.assays) ? info.assays.filter(name => allowed.includes(name)) : [];
  const active = info?.active_assay;
  return active && assays.includes(active) ? [active, ...assays.filter(name => name !== active)] : assays;
}

// Categorical metadata columns (cell types, samples, drawn tissue regions)
// with a usable number of groups.
export function categoricalColumns(info, { exclude = [], minLevels = 2, maxLevels = 64 } = {}) {
  return (info?.meta_cols || [])
    .filter(col => (col.type === 'factor' || col.type === 'character') && col.n_unique >= minLevels && col.n_unique <= maxLevels)
    .map(col => col.name)
    .filter(name => typeof name === 'string' && !exclude.includes(name) && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name));
}
