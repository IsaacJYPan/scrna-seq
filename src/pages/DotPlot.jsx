import { usePlotGeometry, categoryGridSize } from '../hooks/usePlotGeometry';
import LiveUnavailable from '../components/LiveUnavailable';
import PageHeader from '../components/PageHeader';
import React, { useState, useEffect } from 'react';
import Plot, { getPlotHoverStyle } from '../components/Plot';
import { CircleDot, AlertTriangle, ImageDown } from 'lucide-react';
import FigureSavePanel from '../components/FigureSavePanel';
import { publicErrorMessage, responseError } from '../publicError';
import { readWhileBusy } from '../hooks/useObjectInfo';
import { findGeneSuggestions } from '../geneSuggestions';
import { orderGenesByCluster, scaleRows } from './HeatmapPlot';

// Removed API constant
export default function DotPlot({ datasetInfo, pipelineState, sessionReady, userEmail, objectId, callApi, theme, deploymentPolicy, liveUnavailable, liveReopening, setActiveTab }) {
  const chart = usePlotGeometry();
  const [savePanelOpen, setSavePanelOpen] = useState(false);
  const [dotData, setDotData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [geneInput, setGeneInput] = useState('');
  const [genes, setGenes] = useState([]);
  const [geneList, setGeneList] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  // The toolbar appears while the pointer is over the plot so it never sits on data.
  const plotConfig = React.useMemo(() => ({ responsive: true, displayModeBar: 'hover', displaylogo: false }), []);

  const hasClusters = pipelineState?.cluster;

  useEffect(() => {
    if (!sessionReady || !datasetInfo) return;
    readWhileBusy(callApi, '/genes', undefined, {}, { useCache: false })
      .then(d => { if (d.genes) setGeneList(d.genes); })
      .catch(() => {});
  }, [sessionReady, datasetInfo, callApi]);

  const handleInputChange = (val) => {
    setGeneInput(val);
    if (val.length >= 2) {
      setSuggestions(findGeneSuggestions(geneList, val));
    } else {
      setSuggestions([]);
    }
  };

  // A pasted marker list ("CD3E, MS4A1 CD14") adds one chip per gene.
  const addGene = (g) => {
    const targets = String(g || geneInput).split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
    if (targets.length) setGenes(prev => [...new Set([...prev, ...targets])]);
    setGeneInput('');
    setSuggestions([]);
  };

  const removeGene = (g) => setGenes(prev => prev.filter(x => x !== g));

  const fetchDotPlot = async (chosen = genes) => {
    if (chosen.length === 0) return;
    setLoading(true);
    setError(null);
    try {
      const data = await readWhileBusy(callApi, `/dot-plot?genes=${encodeURIComponent(chosen.join(','))}`, undefined, {}, { useCache: false });
      if (data.error) throw responseError(data);
      setDotData(data);
    } catch (e) {
      setError(publicErrorMessage(e, 'The dot plot could not be prepared. Please try again.'));
    }
    setLoading(false);
  };

  // A starting set for people who do not yet know which genes to look at:
  // the two genes that most set each cluster apart, grouped by cluster.
  const [starting, setStarting] = useState(false);
  const startWithClusterGenes = async () => {
    setStarting(true);
    setError(null);
    try {
      const data = await readWhileBusy(callApi, '/heatmap?top_n=2', undefined, {}, { useCache: false });
      if (data.error) throw responseError(data);
      const order = orderGenesByCluster(data.genes, scaleRows(data.z));
      const chosen = [...new Set(order.map((index) => data.genes[index]))];
      setGenes(chosen);
      await fetchDotPlot(chosen);
    } catch (e) {
      setError(publicErrorMessage(e, 'The genes for each cluster could not be found. Add genes by name instead.'));
    }
    setStarting(false);
  };

  const plottedGenes = dotData?.genes == null ? [] : Array.isArray(dotData.genes) ? dotData.genes : [dotData.genes];
  const selectionChanged = dotData && (genes.length !== plottedGenes.length || genes.some((gene, index) => gene !== plottedGenes[index]));

  // Reuse the flattened expression matrix until the result or theme changes.
  const traces = React.useMemo(() => {
    if (!dotData) return [];
    const ensureArray = (v) => {
      if (v === undefined || v === null) return [];
      return Array.isArray(v) ? v : [v];
    };

    const allClusters = ensureArray(dotData.clusters);
    const allGenes = ensureArray(dotData.genes);
    // Theme-aware colorbar text (matches plotText below); a hardcoded dark gray
    // here rendered at ~2.6:1 on the light-mode transparent plot background.
    const colorbarText = theme === 'dark' ? '#94a3b8' : '#475569';

    const avgData = (allGenes.length === 1 && !Array.isArray(dotData.avg_expr?.[0])) 
      ? [dotData.avg_expr] 
      : dotData.avg_expr;
    const pctData = (allGenes.length === 1 && !Array.isArray(dotData.pct_expr?.[0])) 
      ? [dotData.pct_expr] 
      : dotData.pct_expr;

    const x = [];
    const y = [];
    const sizes = [];
    const colors = [];
    const pctCustomData = [];

    allGenes.forEach((g, gi) => {
      allClusters.forEach((cl, ci) => {
        const avgExpr = avgData?.[gi]?.[ci] ?? 0;
        const pctExpr = pctData?.[gi]?.[ci] ?? 0;
        
        x.push(cl);
        y.push(g);
        sizes.push(Math.max(4, pctExpr * 28));
        colors.push(avgExpr);
        pctCustomData.push(pctExpr * 100);
      });
    });

    return [{
      x,
      y,
      type: 'scatter',
      mode: 'markers',
      marker: {
        size: sizes,
        sizemode: 'diameter',
        color: colors,
        colorscale: [
          [0, '#3b0f70'],   // magma-style visible dark
          [0.25, '#8c2981'],
          [0.5, '#de4968'],
          [0.75, '#fe9f6d'],
          [1, '#fcfdbf']
        ],
        showscale: true,
        colorbar: {
          title: { text: 'Average<br>expression', side: 'top', font: { color: colorbarText } },
          thickness: 15, outlinewidth: 0,
          y: 1, yanchor: 'top', lenmode: 'pixels', len: Math.max(110, Math.min(260, allGenes.length * 36)),
          tickfont: { color: colorbarText }
        },
        line: { color: '#1e293b', width: 0.5 },
      },
      customdata: pctCustomData,
      hovertemplate: '<b>%{y}</b><br>Cluster: %{x}<br>Average expression: %{marker.color:.2f}<br>Cells expressing: %{customdata:.1f}%<extra></extra>',
      showlegend: false,
    }];
  }, [dotData, theme]);

  // Cells stay square and the plot keeps its natural size; a 2 x 3 grid is
  // not stretched to the page like a 12 x 12 one.
  const grid = React.useMemo(() => categoryGridSize({
    rows: dotData?.genes || [], columns: dotData?.clusters || [],
    available: chart.width - (chart.compact ? 24 : 64), minCell: 30, maxCell: 48, right: 110,
  }), [dotData, chart.width, chart.compact]);
  const isDark = theme === 'dark';
  const plotText = isDark ? '#94a3b8' : '#475569';
  const plotGrid = isDark ? '#1e293b' : '#d8e0ea';
  const axisTitle = isDark ? '#f8fafc' : '#334155';
  const layout = React.useMemo(() => ({
    autosize: false,
    width: grid.width,
    height: grid.height,
    paper_bgcolor: 'transparent',
    plot_bgcolor: 'transparent',
    font: { color: plotText, size: 12, family: 'Inter, system-ui' },
    hoverlabel: getPlotHoverStyle(theme),
    margin: grid.margin, // top room for the hover toolbar
    xaxis: { 
      title: { text: 'Cluster', font: { size: 13, color: axisTitle }, standoff: 20 },
      type: 'category',
      tickangle: grid.tickangle,
      gridcolor: plotGrid,
      zeroline: false
    },
    yaxis: { 
      title: { text: 'Gene', font: { size: 13, color: axisTitle }, standoff: 20 },
      automargin: true,
      autorange: 'reversed', // the first gene added sits at the top
      
      gridcolor: plotGrid,
      zeroline: false
    },
    showlegend: false,
  }), [plotText, plotGrid, axisTitle, theme, grid]);

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center">
          <CircleDot size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
          <p className="text-textMuted">Open a dataset from Projects first.</p>
        </div>
      </div>
    );
  }

  // Not open in R right now, which says nothing about whether it has clusters.
  if (!hasClusters && (liveUnavailable || liveReopening)) {
    return <LiveUnavailable reopening={liveReopening} onOpenTab={setActiveTab} />;
  }

  if (!hasClusters) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center max-w-sm">
          <AlertTriangle size={48} className="mx-auto text-amber-500 mb-4" />
          <h2 className="text-xl font-bold text-text mb-2">Run clustering first</h2>
          <p className="text-textMuted">The dot plot compares genes across clusters, so it needs clusters. Open Cluster in the sidebar.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-background overflow-y-auto custom-scrollbar">
      <PageHeader title="Dot plot" description="Compare a few genes across clusters at once. A bigger dot means more of the cluster's cells make the gene; a lighter colour means they make more of it." className="px-4 sm:px-8 pt-6 sm:pt-8 pb-4 border-b border-border" actions={
<div className="flex min-w-0 flex-col gap-2 items-start sm:items-end">
          <div className="relative flex flex-wrap items-center gap-2">
          {/* Leftmost, so the input and Plot button stay put when it appears. */}
          {dotData && (
              <button onClick={() => setSavePanelOpen(true)} className="btn btn-ghost border border-border text-sm px-3 py-2 text-primary hover:bg-primary/10 flex items-center gap-1.5">
                <ImageDown size={14} /> Save figure
              </button>
            )}

            <div className="relative">
              <input
                type="text"
                aria-label="Add gene to dot plot"
                value={geneInput}
                onChange={e => handleInputChange(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && addGene()}
                placeholder="Gene name, e.g. CD3E"
                className="bg-surface border border-border text-text text-sm px-3 py-2 rounded-lg w-44 focus:outline-none focus:border-primary"
              />
              {suggestions.length > 0 && (
                <div className="absolute top-full left-0 mt-1 w-full bg-surface border border-border rounded-lg shadow-2xl z-50 overflow-hidden">
                  {suggestions.map(s => (
                    <button key={s} onClick={() => addGene(s)} className="w-full text-left px-3 py-1.5 text-sm text-text hover:bg-primary/10">
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button onClick={() => addGene()} disabled={!geneInput.trim()} className="btn btn-ghost border border-border text-sm px-3 py-2 text-textMuted hover:text-text">
              Add
            </button>
            <button onClick={() => fetchDotPlot()} disabled={loading || genes.length === 0} className="btn btn-primary text-sm px-4 py-2">
              {loading ? <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4 inline-block" /> : 'Plot'}
            </button>
          </div>
          {genes.length > 0 && (
            <div className="flex flex-wrap gap-1.5 justify-end max-w-xs">
              {genes.map(g => (
                <button type="button" key={g} onClick={() => removeGene(g)} aria-label={`Remove ${g}`} className="inline-flex items-center min-h-8 gap-2 px-3 py-1 rounded-full bg-primary/10 border border-primary/30 text-primary text-xs font-medium">
                  {g}
                  <span aria-hidden="true" className="text-primary/60">×</span>
                </button>
              ))}
            </div>
          )}
        </div>
      } />

      {selectionChanged && <p role="status" className="mx-4 sm:mx-8 mt-3 text-sm text-textMuted">Showing the last plotted gene set. Click Plot to apply your current selection.</p>}

      {error && (
        <div className="mx-8 mt-4 p-3 bg-danger/10 border border-danger/30 rounded-lg text-danger text-sm flex items-center gap-2 shrink-0">
          <AlertTriangle size={16} /> {error}
        </div>
      )}

      {dotData && grid.width > chart.width - 48 && <p role="note" className="mx-4 sm:mx-6 mt-3 text-xs text-textMuted">Scroll sideways to see all clusters; point at a dot for its values.</p>}

      <div ref={chart.ref} className="min-w-0 p-3 sm:px-8 sm:py-6 overflow-x-auto" style={{ flex: '1 0 auto', minHeight: dotData ? grid.height + 48 : 380 }}>
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-slate-400">
              <span className="animate-spin border-2 border-primary border-t-transparent rounded-full w-8 h-8 inline-block mb-3" />
              <p className="text-sm">{starting ? 'Finding the genes that set each cluster apart…' : 'Measuring the genes in each cluster…'}</p>
            </div>
          </div>
        ) : dotData ? (
          <div className="mx-auto" style={{ width: grid.width }}>
            <Plot
              data={traces}
              layout={layout}
              config={plotConfig}
              style={{ width: grid.width, height: grid.height }}
            />
            <div className="flex items-center gap-3 text-xs text-textMuted pl-4" aria-label="Dot size key">
              <span>Cells in the cluster making the gene:</span>
              {[0.25, 0.5, 1].map((share) => (
                <span key={share} className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="inline-block rounded-full border border-textMuted/60 bg-textMuted/30" style={{ width: Math.max(4, share * 28), height: Math.max(4, share * 28) }} />
                  {share * 100}%
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-textMuted max-w-sm">
              <CircleDot size={48} className="mx-auto mb-4 opacity-30" />
              <p className="text-sm mb-4">Type gene names above, or start with the genes that most set each cluster apart.</p>
              <button type="button" onClick={startWithClusterGenes} disabled={starting} className="btn btn-primary text-sm px-4 py-2">
                Start with each cluster's top genes
              </button>
            </div>
          </div>
        )}
      </div>

      <FigureSavePanel
        isOpen={savePanelOpen}
        onClose={() => setSavePanelOpen(false)}
        plotType="DotPlot"
        baseParams={{ features: plottedGenes, groupBy: 'seurat_clusters', groupCount: dotData?.clusters?.length || 0 }}
        userEmail={userEmail || ''}
        objectId={objectId || ''}
        deploymentPolicy={deploymentPolicy}
      />
    </div>
  );
}
