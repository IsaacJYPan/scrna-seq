import { usePlotGeometry } from '../hooks/usePlotGeometry';
import PageHeader from '../components/PageHeader';
import React, { useState, useEffect } from 'react';
import Plot, { getPlotHoverStyle } from '../components/Plot';
import { AlertTriangle, Palette, Sun, Moon, ImageDown } from 'lucide-react';
import FigureSavePanel from '../components/FigureSavePanel';
import { publicErrorMessage, responseError } from '../publicError';
import { readWhileBusy } from '../hooks/useObjectInfo';
import UmapPrerequisiteNotice, { hasUmapResult } from '../components/UmapPrerequisiteNotice';
import { findGeneSuggestions } from '../geneSuggestions';

// Removed API constant
// Dark mode: faithful magma ramp, starting at a dark purple visible against the navy background
const DARK_COLORSCALE = [
  [0,    '#3b0f70'],   // deep indigo-purple (visible on dark bg, not blue)
  [0.25, '#8c2981'],   // magenta-purple
  [0.5,  '#de4968'],   // crimson-pink
  [0.75, '#fe9f6d'],   // peach-orange
  [1,    '#fcfdbf'],   // pale yellow-white
];

// Light mode: standard Blues scale (white → dark blue) — common in scRNA-seq publications
const LIGHT_COLORSCALE = 'Blues';
const LIGHT_CHART_PALETTE = {
  background: '#ffffff',
  text: '#334155',
  mutedText: '#475569',
  grid: '#e2e8f0',
  line: '#cbd5e1',
};
const DARK_CHART_PALETTE = {
  background: '#0e1626',
  text: '#f1f5f9',
  mutedText: '#9fb0c9',
  grid: '#29364b',
  line: '#34445d',
};

export default function FeaturePlot({ datasetInfo, pipelineState, sessionReady, userEmail, objectId, callApi, deploymentPolicy, onNavigateToUmap, theme = 'light' }) {
  const chart = usePlotGeometry();
  const [savePanelOpen, setSavePanelOpen] = useState(false);
  const [gene, setGene] = useState('');
  const [geneInput, setGeneInput] = useState('');
  const [plotData, setPlotData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [geneList, setGeneList] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  const [lightMode, setLightMode] = useState(theme !== 'dark');
  // The toolbar appears while the pointer is over the plot so it never sits on data.
  const plotConfig = React.useMemo(() => ({ responsive: true, displayModeBar: 'hover', displaylogo: false }), []);

  useEffect(() => { setLightMode(theme !== 'dark'); }, [theme]);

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

  const fetchFeaturePlot = async (g) => {
    const requested = String(g || geneInput).trim();
    const target = geneList.find(item => item.toLowerCase() === requested.toLowerCase());
    if (requested && !target) {
      setError(`Gene "${requested}" was not found.`);
      setPlotData(null);
      setSuggestions([]);
      return;
    }
    if (!target) return;
    setLoading(true);
    setError(null);
    setPlotData(null);
    setSuggestions([]);
    try {
      const data = await readWhileBusy(callApi, `/feature-values?gene=${encodeURIComponent(target)}`, undefined, {}, { useCache: false });
      if (data.error) throw responseError(data);
      setPlotData(data);
      setGene(target);
      setGeneInput(target);
    } catch (e) {
      setError(publicErrorMessage(e, 'The feature plot could not be prepared. Please try again.'));
    }
    setLoading(false);
  };

  const hasUmap = hasUmapResult(pipelineState);

  const colorscale = lightMode ? LIGHT_COLORSCALE : DARK_COLORSCALE;
  const palette = lightMode ? LIGHT_CHART_PALETTE : DARK_CHART_PALETTE;
  // Plotly's 'Blues' goes dark→light by default; reverse so low expression = white
  const reversescale = lightMode;

  // Stable figure props let Plotly skip a full redraw while editing a gene or
  // opening the export panel. Result and palette changes still update it.
  // Cells that make the most are drawn last, on top of cells that make none.
  const ordered = React.useMemo(() => {
    if (!plotData?.expression) return null;
    const order = plotData.expression.map((_, index) => index)
      .sort((x, y) => (plotData.expression[x] ?? 0) - (plotData.expression[y] ?? 0));
    return {
      u1: order.map(index => plotData.u1[index]),
      u2: order.map(index => plotData.u2[index]),
      expression: order.map(index => plotData.expression[index]),
    };
  }, [plotData]);
  const trace = React.useMemo(() => ordered ? [{
    type: 'scattergl',
    mode: 'markers',
    x: ordered.u1,
    y: ordered.u2,
    marker: {
      size: 4,
      color: ordered.expression,
      colorscale,
      reversescale,
      showscale: true,
      colorbar: {
        // Below the ticks, as on the dot plot; above or beside a horizontal bar
        // the title overlapped the bar.
        title: { text: `${gene} (expression)`, side: 'bottom', font: { color: palette.text } },
        thickness: 14, outlinewidth: 0,
        orientation: 'h', yref: 'container', y: 0.015, xref: 'container', x: 0.5, xanchor: 'center', yanchor: 'bottom',
        len: 0.6,
        tickfont: { color: palette.mutedText },
      },
      opacity: 0.9,
    },
    hovertemplate: `<b>${gene}</b><br>Expression: %{marker.color:.2f}<extra></extra>`,
  }] : [], [ordered, gene, colorscale, reversescale, palette]);

  const layout = React.useMemo(() => ({
    autosize: true,
    paper_bgcolor: palette.background,
    plot_bgcolor: palette.background,
    font: {
      color: palette.text,
      size: 12,
      family: 'Inter, system-ui',
    },
    hoverlabel: getPlotHoverStyle(lightMode ? 'light' : 'dark'),
    margin: { l: 44, r: 12, t: 36, b: 120 }, // top room for the hover toolbar
    xaxis: {
      title: { text: 'UMAP 1', font: { size: 12, color: palette.text } },
      tickfont: { color: palette.mutedText },
      showgrid: false,
      linecolor: palette.line,
      zeroline: false,
      constrain: 'domain',
    },
    yaxis: {
      title: { text: 'UMAP 2', font: { size: 12, color: palette.text } },
      tickfont: { color: palette.mutedText },
      showgrid: false,
      linecolor: palette.line,
      zeroline: false,
      // Equal units on both axes, as on the UMAP page, so the map is not stretched.
      scaleanchor: 'x',
      scaleratio: 1,
    },
    showlegend: false,
    // Plotly mutates zoom ranges in this object; a new result needs fresh axes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [palette, lightMode, plotData]);

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center">
          <Palette size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
          <p className="text-textMuted">Open a dataset from Projects first.</p>
        </div>
      </div>
    );
  }

  if (!hasUmap) {
    return <div className="h-full overflow-y-auto bg-background"><PageHeader title="Feature Plot" description="Colour each cell on the UMAP map by how much of one gene it makes. Darker cells make more." className="px-4 sm:px-8 pt-6 pb-4 border-b border-border" /><UmapPrerequisiteNotice onNavigateToUmap={onNavigateToUmap} /></div>;
  }

  return (
    <div className="h-full w-full flex flex-col bg-background overflow-y-auto custom-scrollbar">
      <PageHeader title="Feature Plot" description="Colour each cell on the UMAP map by how much of one gene it makes. Darker cells make more." className="px-4 sm:px-8 pt-6 sm:pt-8 pb-4 border-b border-border" actions={
<div className="relative flex flex-wrap min-w-0 items-center gap-2">
          {/* Leftmost, so the input and Plot button stay put when it appears. */}
          {plotData && (
            <button onClick={() => setSavePanelOpen(true)} className="btn btn-ghost border border-border text-sm px-3 py-2 text-primary hover:bg-primary/10 flex items-center gap-1.5">
              <ImageDown size={14} /> Save figure
            </button>
          )}

          {/* Light / Dark toggle */}
          <button
            onClick={() => setLightMode(m => !m)}
            title={lightMode ? 'Dark background' : 'White background'}
            aria-label={lightMode ? 'Dark background' : 'White background'}
            className="flex items-center px-2.5 py-2 rounded-lg border border-border text-textMuted hover:text-text hover:border-primary transition-colors text-sm"
          >
            {lightMode ? <Moon size={16} /> : <Sun size={16} />}
          </button>

          <div className="relative">
            <input
              type="text"
              aria-label="Gene name"
              value={geneInput}
              onChange={e => handleInputChange(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && fetchFeaturePlot()}
              placeholder="Gene name, e.g. CD3E"
              className="bg-surface border border-border text-text text-sm px-3 py-2 rounded-lg w-52 focus:outline-none focus:border-primary"
            />
            {suggestions.length > 0 && (
              <div className="absolute top-full left-0 mt-1 w-full bg-surface border border-border rounded-lg shadow-2xl z-50 overflow-hidden">
                {suggestions.map(s => (
                  <button
                    key={s}
                    onClick={() => fetchFeaturePlot(s)}
                    className="w-full text-left px-3 py-1.5 text-sm text-textMuted hover:bg-primary/10 hover:text-text transition-colors"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            onClick={() => fetchFeaturePlot()}
            disabled={loading || !geneInput.trim()}
            className="btn btn-primary text-sm px-4 py-2"
          >
            {loading ? <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4 inline-block" /> : 'Plot'}
          </button>
        </div>
      } />

      {error && (
        <div className="mx-8 mt-4 p-3 bg-danger/10 border border-danger/30 rounded-lg text-danger text-sm flex items-center gap-2 shrink-0">
          <AlertTriangle size={16} /> {error}
        </div>
      )}

      <div ref={chart.ref} className="flex-1 min-h-[380px] min-w-0 p-3 sm:px-8 sm:py-6 overflow-hidden">
        {plotData ? (
          <Plot
            preferSvg
            data={trace}
            layout={layout}
            config={plotConfig}
            style={{ width: '100%', height: '100%' }}
            useResizeHandler
          />
        ) : (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-slate-400">
              <Palette size={48} className="mx-auto mb-4 opacity-30" />
              <p className="text-sm">Type a gene name above and press Enter.</p>
            </div>
          </div>
        )}
      </div>
      <FigureSavePanel
        isOpen={savePanelOpen}
        onClose={() => setSavePanelOpen(false)}
        plotType="FeaturePlot"
        baseParams={{ features: gene ? [gene] : [], groupBy: 'seurat_clusters' }}
        userEmail={userEmail || ''}
        objectId={objectId || ''}
        deploymentPolicy={deploymentPolicy}
      />
    </div>
  );
}
