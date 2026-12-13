import { usePlotGeometry, categoryGridSize } from '../hooks/usePlotGeometry';
import LiveUnavailable from '../components/LiveUnavailable';
import PageHeader from '../components/PageHeader';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import Plot, { getPlotHoverStyle } from '../components/Plot';
import { Grid3x3, AlertTriangle, ImageDown } from 'lucide-react';
import FigureSavePanel from '../components/FigureSavePanel';
import { publicErrorMessage, responseError } from '../publicError';
import { readWhileBusy } from '../hooks/useObjectInfo';

// Each gene scaled across clusters (z-score), as marker heatmaps are usually
// shown: otherwise one highly expressed gene sets the colour range and every
// other row reads as flat. A gene with no spread across clusters stays 0.
export function scaleRows(z) {
  return (z || []).map((row) => {
    const values = row.map(Number);
    const mean = values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
    const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length - 1));
    return values.map((value) => (sd > 0 ? (value - mean) / sd : 0));
  });
}

// Groups each gene under the cluster where it is highest, clusters in their
// own order, so the plot reads as a diagonal of blocks from top left. Rows are
// returned top first; the plot draws them with a reversed axis.
export function orderGenesByCluster(genes, z) {
  const rows = (genes || []).map((gene, index) => {
    const values = (z?.[index] || []).map(Number);
    let best = 0;
    values.forEach((value, column) => { if (value > values[best]) best = column; });
    return { gene, index, best, peak: values[best] ?? 0 };
  });
  rows.sort((a, b) => a.best - b.best || b.peak - a.peak || a.index - b.index);
  return rows.map((row) => row.index);
}

export default function HeatmapPlot({ datasetInfo, pipelineState, sessionReady, userEmail, objectId, callApi, theme, deploymentPolicy, liveUnavailable, liveReopening, setActiveTab }) {
  const [heatmapData, setHeatmapData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [topN, setTopN] = useState(5);
  const [scaled, setScaled] = useState(true);
  const chart = usePlotGeometry();
  const [savePanelOpen, setSavePanelOpen] = useState(false);
  // The toolbar appears while the pointer is over the plot so it never sits on data.
  const plotConfig = React.useMemo(() => ({ responsive: true, displayModeBar: 'hover', displaylogo: false }), []);

  const hasDeg = pipelineState?.cluster;

  // Only the newest request may change the page, so an older one that fails
  // late cannot put an error above a heatmap that loaded.
  const latestRequest = useRef(0);
  const fetchHeatmap = useCallback(async () => {
    const request = ++latestRequest.current;
    const isLatest = () => latestRequest.current === request;
    setLoading(true);
    setError(null);
    try {
      const data = await readWhileBusy(callApi, `/heatmap?top_n=${topN}`, isLatest, {}, { useCache: false });
      if (!isLatest()) return;
      if (data.error) throw responseError(data);
      setHeatmapData(data);
    } catch (e) {
      if (!isLatest()) return;
      setError(publicErrorMessage(e, 'The marker heatmap could not be prepared. Please try again.'));
    }
    setLoading(false);
  }, [callApi, topN]);

  useEffect(() => {
    if (sessionReady && hasDeg) fetchHeatmap();
    return () => { latestRequest.current += 1; };
  }, [sessionReady, hasDeg, fetchHeatmap]);

  const trace = React.useMemo(() => {
    if (!heatmapData) return [];
    const scaledRows = scaleRows(heatmapData.z);
    const order = orderGenesByCluster(heatmapData.genes, scaledRows);
    const pick = (rows) => order.map((index) => rows[index]);
    return [{
    type: 'heatmap',
    z: pick(scaled ? scaledRows : heatmapData.z),
    customdata: pick(heatmapData.z),
    x: heatmapData.clusters,
    y: pick(heatmapData.genes),
    ...(scaled
      ? { colorscale: [[0, '#2166ac'], [0.5, '#f7f7f7'], [1, '#b2182b']], zmid: 0 }
      : { colorscale: 'Viridis' }),
    hovertemplate: scaled
      ? '<b>%{y}</b><br>Cluster: %{x}<br>Average expression: %{customdata:.2f}<br>Compared with other clusters: %{z:.2f}<extra></extra>'
      : '<b>%{y}</b><br>Cluster: %{x}<br>Average expression: %{z:.2f}<extra></extra>',
    colorbar: { thickness: 14, outlinewidth: 0, y: 1, yanchor: 'top', lenmode: 'pixels', len: Math.max(110, Math.min(260, (heatmapData.genes?.length || 1) * 36)), title: { text: scaled ? 'Compared with<br>other clusters' : 'Average<br>expression', side: 'top' } },
  }];
  }, [heatmapData, scaled]);

  // Cells stay square and the plot keeps its natural size; a 2 x 3 grid is
  // not stretched to the page like a 12 x 12 one.
  const grid = React.useMemo(() => categoryGridSize({
    rows: heatmapData?.genes || [], columns: heatmapData?.clusters || [],
    available: chart.width - (chart.compact ? 24 : 64), minCell: 18, maxCell: 48, right: 110,
  }), [heatmapData, chart.width, chart.compact]);
  const isDark = theme === 'dark';
  const plotText = isDark ? '#94a3b8' : '#475569';
  const plotGrid = isDark ? '#1e293b' : '#d8e0ea';
  const layout = React.useMemo(() => ({
    autosize: false,
    width: grid.width,
    height: grid.height,
    paper_bgcolor: 'transparent',
    plot_bgcolor: 'transparent',
    font: { color: plotText, size: 12, family: 'Inter, system-ui' },
    hoverlabel: getPlotHoverStyle(theme),
    margin: grid.margin, // top room for the hover toolbar
    xaxis: { title: { text: 'Cluster' }, automargin: true, type: 'category', tickangle: grid.tickangle, gridcolor: plotGrid },
    yaxis: { title: { text: 'Gene' }, automargin: true, gridcolor: plotGrid, autorange: 'reversed' },
  }), [plotText, plotGrid, theme, grid]);

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center">
          <Grid3x3 size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
          <p className="text-textMuted">Open a dataset from Projects first.</p>
        </div>
      </div>
    );
  }

  // Not open in R right now, which says nothing about whether it has clusters.
  if (!hasDeg && (liveUnavailable || liveReopening)) {
    return <LiveUnavailable reopening={liveReopening} onOpenTab={setActiveTab} />;
  }

  if (!hasDeg) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center max-w-sm">
          <AlertTriangle size={48} className="mx-auto text-amber-500 mb-4" />
          <h2 className="text-xl font-bold text-text mb-2">Run clustering first</h2>
          <p className="text-textMuted">The heatmap shows the genes that set each cluster apart, so it needs clusters. Open Cluster in the sidebar.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-background overflow-y-auto custom-scrollbar">
      <PageHeader title="Heatmap" description={scaled
        ? 'Each row is a gene. Red shows higher expression relative to other clusters, blue shows lower.'
        : 'Each row shows a gene’s average expression across clusters.'} className="px-4 sm:px-8 pt-6 sm:pt-8 pb-4 border-b border-border" actions={
<div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-textMuted font-medium" title="Show each gene relative to its own average across clusters. Turn off to see raw average expression.">
            <input type="checkbox" checked={scaled} onChange={e => setScaled(e.target.checked)} />
            Compare clusters per gene
          </label>
          <label htmlFor="heatmap-top-n" className="text-xs text-textMuted font-medium">Genes per cluster</label>
          <input
            id="heatmap-top-n"
            type="number"
            min={1} max={20}
            value={topN}
            onChange={e => setTopN(parseInt(e.target.value) || 5)}
            className="w-16 bg-surface border border-border text-text text-sm px-2 py-1.5 rounded focus:outline-none focus:border-primary"
          />
          <button onClick={fetchHeatmap} disabled={loading} className="btn btn-primary text-sm px-4 py-2">
            {loading ? <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4 inline-block" /> : 'Update'}
          </button>
          {heatmapData && (
            <button onClick={() => setSavePanelOpen(true)} className="btn btn-ghost border border-border text-sm px-3 py-2 text-primary hover:bg-primary/10 flex items-center gap-1.5">
              <ImageDown size={14} /> Save figure
            </button>
          )}
        </div>
      } />

      {error && (
        <div className="mx-8 mt-4 p-3 bg-danger/10 border border-danger/30 rounded-lg text-danger text-sm flex items-center gap-2 shrink-0">
          <AlertTriangle size={16} /> {error}
        </div>
      )}

      {heatmapData && grid.width > chart.width - 48 && <p role="note" className="mx-4 sm:mx-6 mt-3 text-xs text-textMuted">Scroll sideways to see all clusters; point at a square for its values.</p>}

      <div ref={chart.ref} className="min-w-0 p-3 sm:px-8 sm:py-6 overflow-x-auto" style={{ flex: '1 0 auto', minHeight: heatmapData ? grid.height + 48 : 380 }}>
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-slate-400">
              <span className="animate-spin border-2 border-primary border-t-transparent rounded-full w-8 h-8 inline-block mb-3" />
              <p className="text-sm">Finding the genes that set each cluster apart…</p>
            </div>
          </div>
        ) : heatmapData ? (
          <Plot
            data={trace}
            layout={layout}
            config={plotConfig}
            style={{ width: grid.width, height: grid.height }}
            className="mx-auto"
          />
        ) : (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-slate-400">
              <Grid3x3 size={48} className="mx-auto mb-4 opacity-30" />
              <p className="text-sm">Click Update to draw the heatmap.</p>
            </div>
          </div>
        )}
      </div>
      <FigureSavePanel
        isOpen={savePanelOpen}
        onClose={() => setSavePanelOpen(false)}
        plotType="Heatmap"
        baseParams={{ features: heatmapData?.genes || [], groupBy: 'seurat_clusters', top_n: topN, groupCount: heatmapData?.clusters?.length || 0 }}
        userEmail={userEmail || ''}
        objectId={objectId || ''}
        deploymentPolicy={deploymentPolicy}
      />
    </div>
  );
}
