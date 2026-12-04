import React, { useEffect, useMemo, useState } from 'react';
import PageHeader from '../components/PageHeader';
import LiveUnavailable from '../components/LiveUnavailable';
import Plot, { getPlotHoverStyle } from '../components/Plot';
import { clusterPalette } from '../clusterColors';
import { useRestoredReduction } from '../hooks/useRestoredReduction';
import { interleavedScatter, orderedGroupTraces } from './UMAPView';

// Spots drawn where they sit on the tissue image, coloured like the UMAP, so
// clusters can be read as tissue regions. R serves the coordinates through
// the same read-only route as the UMAP; nothing is computed or recorded here.
export default function TissueMap({ callApi, datasetInfo, sessionReady, rSessionId, userEmail, objectId, currentWs, theme, liveUnavailable, liveReopening, uploadedOnly, setActiveTab }) {
  const [colorBy, setColorBy] = useState('');
  const [image, setImage] = useState('');
  const [data, setData] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const contextKey = JSON.stringify([userEmail, objectId, rSessionId, sessionReady, colorBy, image]);
  const restored = useRestoredReduction({
    callApi, reduction: 'spatial', contextKey, groupBy: colorBy, image,
    enabled: !!(datasetInfo && sessionReady),
    onReset: () => { setData(null); setHighlight(null); },
    onResult: setData,
  });

  const [colorOptions, setColorOptions] = useState([]);
  const offered = data?.result?.group_by_options;
  useEffect(() => {
    if (Array.isArray(offered)) setColorOptions(offered.filter(value => typeof value === 'string'));
  }, [offered]);

  // A result made from several Visium sections keeps one tissue image per
  // section; R draws one at a time, so the reader picks which.
  const [imageOptions, setImageOptions] = useState([]);
  const offeredImages = data?.result?.images;
  useEffect(() => {
    if (Array.isArray(offeredImages)) setImageOptions(offeredImages.filter(value => typeof value === 'string'));
  }, [offeredImages]);
  const shownImage = image || data?.result?.settings?.image || '';

  const annotations = currentWs?.annotations;
  const scatter = useMemo(() => {
    const groups = orderedGroupTraces(data?.result?.trace_data);
    const names = groups.map(trace => annotations?.[String(trace.name || '').replace('Cluster ', '')] || trace.name);
    return interleavedScatter(groups, {
      colours: clusterPalette(groups.length), names, highlight, svg: groups.length > 0 && data.result.n_points <= 10000,
      size: data?.result?.n_points > 20000 ? 3 : 5, hoverStyle: getPlotHoverStyle(theme),
    });
  }, [data, annotations, highlight, theme]);

  const plotText = theme === 'dark' ? '#94a3b8' : '#475569';
  const layout = useMemo(() => ({
    autosize: true,
    uirevision: 'tissue',
    margin: { l: 10, r: 10, t: 10, b: 10 },
    paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
    font: { color: plotText, size: 12 },
    // Image rows grow downwards, so the y axis is reversed to match the slide.
    xaxis: { visible: false, constrain: 'domain' },
    yaxis: { visible: false, autorange: 'reversed', scaleanchor: 'x', scaleratio: 1 },
    showlegend: false,
    hovermode: 'closest',
    hoverlabel: getPlotHoverStyle(theme),
  }), [plotText, theme]);

  if (!data && (liveUnavailable || liveReopening || uploadedOnly)) {
    return <LiveUnavailable reopening={liveReopening} uploadedOnly={uploadedOnly} onOpenTab={setActiveTab} />;
  }

  const result = data?.result;
  return (
    <div className="page-scroll flex flex-col custom-scrollbar">
      <PageHeader title="Tissue Map" description="Spots in their place on the tissue, coloured by cluster or another grouping." className="mb-6" />
      {restored.error && <div role="alert" className="card p-4 mb-4 text-danger">
        {restored.error} <button onClick={restored.retry} className="underline">Retry</button>
      </div>}
      {restored.missing && !restored.error && (
        <div className="card p-6 text-sm text-textMuted">
          This analysis has no tissue image. Run the spatial pipeline on a Visium or Visium HD dataset from Pipelines, then open its result here.
          <div className="mt-3"><button type="button" className="btn btn-secondary" onClick={() => setActiveTab?.('pipeline-manager')}>Open Pipelines</button></div>
        </div>
      )}
      {restored.loading && !result && <div className="card p-6 text-sm text-textMuted" role="status">Loading tissue positions…</div>}
      {result && (
        <div className="flex flex-col lg:flex-row gap-4 min-h-[480px] flex-1">
          <div className="card relative flex-1 min-h-[420px] p-2">
            <Plot data={scatter.traces} layout={layout} useResizeHandler className="w-full h-full"
              config={{ displaylogo: false, responsive: true, modeBarButtonsToRemove: ['lasso2d', 'select2d'] }} />
          </div>
          <div className="card p-4 lg:w-72 flex flex-col">
            <h4 className="font-semibold border-b border-border pb-2 mb-3 text-text text-sm">Spot groups</h4>
            <p className="mb-3 text-xs text-textMuted">
              {result.n_cells.toLocaleString()} spots{result.sampled ? `, ${result.n_points.toLocaleString()} drawn` : ''}
            </p>
            {imageOptions.length > 1 && (
              <label className="mb-3 block text-xs font-medium text-textMuted">Section
                <select className="input mt-1 w-full text-sm" value={shownImage} onChange={event => setImage(event.target.value)}>
                  {imageOptions.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
            )}
            {(colorOptions.length > 0 || colorBy) && (
              <label className="mb-3 block text-xs font-medium text-textMuted">Colour by
                <select className="input mt-1 w-full text-sm" value={colorBy} onChange={event => setColorBy(event.target.value)}>
                  <option value="">Current identities</option>
                  {colorOptions.map(column => <option key={column} value={column}>{column}</option>)}
                </select>
              </label>
            )}
            <p className="mb-2 text-xs text-textMuted">Click a group to show it over the others.</p>
            <div role="region" aria-label="Spot group counts" tabIndex={0} className="space-y-1.5 overflow-y-auto flex-1 custom-scrollbar rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              {scatter.legend.map((group, i) => (group.count === 0 ? null : (
                <button key={group.name} type="button" aria-pressed={highlight === i}
                  onClick={() => setHighlight(current => (current === i ? null : i))}
                  className={`flex w-full items-center gap-2 text-left text-xs p-1.5 rounded hover:bg-white/5 ${highlight === i ? 'bg-primary/10 ring-1 ring-primary' : ''} ${highlight !== null && highlight !== i ? 'opacity-50' : ''}`}>
                  <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: group.color }}></span>
                  <span className="text-text">{group.name}</span>
                  <span className="ml-auto text-textMuted font-mono">{group.count}</span>
                </button>
              )))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
