import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { DEFAULT_SWEEP_RESOLUTIONS, describeSweepChanges, parseResolutionList } from './resolutionSweepModel';
import { readWhileBusy } from '../hooks/useObjectInfo';

const SWEEP_SEED = 42;

function SizeBar({ clusters, total }) {
  return (
    <div className="flex h-3 w-full overflow-hidden rounded bg-black/5 dark:bg-white/5" aria-hidden="true">
      {clusters.map((cluster, index) => (
        <div
          key={cluster.id}
          title={`Cluster ${cluster.id}: ${cluster.cells.toLocaleString()} cells`}
          className={index % 2 ? 'bg-primary/50' : 'bg-primary/80'}
          style={{ width: `${(100 * cluster.cells) / Math.max(total, 1)}%` }}
        />
      ))}
    </div>
  );
}

// Clusters a copy of the data at several resolutions so they can be compared
// before choosing one. Nothing here changes the saved clustering.
export default function ResolutionSweep({ callApi, dims, kParam, algorithm, nStart, onUseResolution }) {
  const [text, setText] = useState(DEFAULT_SWEEP_RESOLUTIONS);
  const [state, setState] = useState({ status: 'idle', sweep: null, error: '' });
  const parsed = parseResolutionList(text);

  const compare = async () => {
    if (parsed.error) return;
    setState({ status: 'running', sweep: null, error: '' });
    try {
      const query = new URLSearchParams({
        resolutions: parsed.values.join(','), dims: String(dims), k_param: String(kParam),
        algorithm: String(algorithm), n_start: String(nStart), seed: String(SWEEP_SEED),
      });
      const data = await readWhileBusy(callApi, `/cluster-sweep?${query}`, undefined, {}, { useCache: false });
      if (!data || data.error || !Array.isArray(data.resolutions)) {
        setState({ status: 'error', sweep: null, error: data?.error || 'The comparison could not be run.' });
        return;
      }
      setState({ status: 'ready', sweep: data, error: '' });
    } catch {
      setState({ status: 'error', sweep: null, error: 'The comparison could not be run.' });
    }
  };

  const changes = state.sweep ? describeSweepChanges(state.sweep) : [];
  const total = Number(state.sweep?.cells) || 0;

  return (
    <details className="card p-4 sm:p-6 group">
      <summary className="flex cursor-pointer list-none items-center gap-2 font-semibold text-text">
        <ChevronRight size={14} className="text-primary transition-transform group-open:rotate-90" aria-hidden="true" />
        Compare resolutions
      </summary>
      <p className="mt-3 text-sm text-textMuted">
        Cluster at several resolutions side by side to see which groups stay together and which split as the
        resolution rises. A split that holds across resolutions and has its own marker genes is worth a closer look.
        Your saved clustering is not changed.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="min-w-[16rem] flex-1 text-sm">
          <span className="mb-1.5 block text-xs font-medium text-textMuted">Resolutions</span>
          <input
            value={text}
            onChange={event => setText(event.target.value)}
            className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none"
          />
        </label>
        <button type="button" className="btn btn-secondary" disabled={Boolean(parsed.error) || state.status === 'running'} onClick={compare}>
          {state.status === 'running' ? 'Comparing…' : 'Compare'}
        </button>
      </div>
      {parsed.error && text.trim() && <p className="mt-2 text-xs text-danger">{parsed.error}</p>}
      {state.status === 'error' && <p role="alert" className="mt-3 text-sm text-danger">{state.error}</p>}
      {state.status === 'ready' && (
        <div className="mt-5 space-y-5">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-textMuted">
                <th className="w-24 pb-2 font-medium">Resolution</th>
                <th className="w-24 pb-2 font-medium">Clusters</th>
                <th className="pb-2 font-medium">Cluster sizes</th>
                <th className="w-40 pb-2" />
              </tr>
            </thead>
            <tbody>
              {state.sweep.resolutions.map(level => (
                <tr key={level.resolution} className="border-t border-border/60">
                  <td className="py-2 font-mono">{level.resolution}</td>
                  <td className="py-2">{level.n_clusters}</td>
                  <td className="py-2 pr-4"><SizeBar clusters={level.clusters} total={total} /></td>
                  <td className="py-2 text-right">
                    {onUseResolution && (
                      <button type="button" className="text-xs underline" onClick={() => onUseResolution(level.resolution)}>
                        Use this resolution
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            <h4 className="text-sm font-semibold text-text">What changes as the resolution rises</h4>
            <ul className="mt-2 space-y-2 text-sm">
              {changes.map(step => (
                <li key={`${step.fromResolution}-${step.toResolution}`}>
                  <span className="font-mono text-xs text-textMuted">{step.fromResolution} → {step.toResolution}: </span>
                  {!step.splits.length && !step.merges.length && <span className="text-textMuted">no clear splits.</span>}
                  {step.splits.map(split => (
                    <span key={`s${split.from}`} className="mr-3 inline-block">
                      cluster {split.from} splits into {split.into.map(part => `${part.id} (${part.cells})`).join(', ')}.
                    </span>
                  ))}
                  {step.merges.length > 0 && (
                    <span className="inline-block text-amber-700 dark:text-amber-300" title="Cells from several clusters end up together. Boundaries here are not stable.">
                      Reshuffled: {step.merges.map(merge => `${merge.to} draws from ${merge.from.join(' and ')}`).join('; ')}.
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-textMuted">Cluster numbers are assigned separately at each resolution, so the same number can mean different cells.</p>
        </div>
      )}
    </details>
  );
}
