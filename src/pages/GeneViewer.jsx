import { publicErrorMessage } from '../publicError';
import { readWhileBusy } from '../hooks/useObjectInfo';
import { usePlotGeometry } from '../hooks/usePlotGeometry';
import './analysisUi.css';
import PageHeader from '../components/PageHeader';
import React, { useState } from 'react';
import { Search, BarChart3, Play, Layers, ChevronDown, ChevronRight, ImageDown } from 'lucide-react';
import Plot, { getPlotHoverStyle } from '../components/Plot';
import FigureSavePanel from '../components/FigureSavePanel';
import UmapPrerequisiteNotice, { hasUmapResult } from '../components/UmapPrerequisiteNotice';

const GENE_CATEGORIES = {
  'T cells': ['CD3E','CD3D','CD3G','CD4','CD8A','CD8B','IL7R','CCR7','TCF7','LEF1','CD2','CD27','CD28','ICOS','CTLA4','PDCD1','IL2RA','IFNG','TNF','GZMA','GZMB','GZMK','PRF1'],
  'B cells': ['CD79A','CD79B','MS4A1','CD19','CD22','CD40','PAX5','TCL1A','VPREB3','FCER2','IGHM','IGHD','IGKC','BLK','BANK1','LINC00926'],
  'Monocytes and macrophages': ['LYZ','CD14','FCGR3A','S100A8','S100A9','S100A12','CST3','FCN1','VCAN','MNDA','CD68','CD163','AIF1','FTL','TYROBP','FCER1G','LGALS1','CFD'],
  'NK cells': ['GNLY','NKG7','KLRD1','KLRB1','KLRC1','KLRF1','NCAM1','FGFBP2','SPON2','XCL1','CTSW','GZMB'],
  'Dendritic cells': ['FCER1A','CD1C','CLEC4C','CLEC10A','IRF4','IRF8','JCHAIN','IL3RA','NRP1','LILRA4','PLD4','TCF4'],
  'Platelets': ['PPBP','PF4','GP9','NRGN','TUBB1','SPARC','GNG11','SDPR','CLU'],
  'Housekeeping': ['ACTB','GAPDH','B2M','MALAT1','TMSB4X','EEF1A1','RPL13','RPS27'],
  'Dividing cells': ['MKI67','TOP2A','STMN1','HMGB2','TYMS','CDK1','PCNA','MCM5'],
  'Mitochondrial': ['MT-CO1','MT-CO2','MT-ND1','MT-ND4','MT-ATP6','MT-CYB','MT-RNR1','MT-RNR2'],
};

const COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f97316', '#22c55e', '#eab308'];

function median(sorted) {
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function formatViolinData(data) {
  if (!data) return [];
  const { expression, clusters } = data;
  // Numeric cluster ids sort as numbers (0, 1, 2, …, 10), not as text.
  const uniqueClusters = [...new Set(clusters)].sort((a, b) => {
    const na = Number(a); const nb = Number(b);
    return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : String(a).localeCompare(String(b));
  });
  const violins = [];
  const summary = { type: 'scatter', mode: 'markers', x: [], y: [], customdata: [], showlegend: false,
    marker: { size: 1, opacity: 0 },
    hovertemplate: '<b>Cluster %{x}</b><br>Median %{customdata[0]:.2f} · mean %{customdata[1]:.2f}<br>%{customdata[2]:.0f}% of %{customdata[3]:,} cells express<extra></extra>' };

  uniqueClusters.forEach((cl, i) => {
    const pts = expression.filter((_, idx) => clusters[idx] === cl);
    // The axis is titled Cluster, so each tick is just the cluster's name.
    const name = String(cl);
    // Plotly's violin hover lists every statistic (min, q1, median, kde, ...)
    // as separate overlapping labels. Skip it and give each cluster one
    // concise summary label instead.
    violins.push({
      type: 'violin',
      x: pts.map(() => name),
      y: pts,
      name,
      // Expression is never negative, so the curve stops at the data.
      spanmode: 'hard',
      box: { visible: true },
      meanline: { visible: true },
      line: { color: COLORS[i % COLORS.length] },
      fillcolor: COLORS[i % COLORS.length] + '40',
      points: false,
      hoverinfo: 'skip',
    });
    const sorted = [...pts].sort((a, b) => a - b);
    const mean = pts.length ? pts.reduce((sum, value) => sum + value, 0) / pts.length : 0;
    const expressing = pts.length ? 100 * pts.filter(value => value > 0).length / pts.length : 0;
    summary.x.push(name);
    summary.y.push(median(sorted));
    summary.customdata.push([median(sorted), mean, expressing, pts.length]);
  });
  return [...violins, summary];
}

export function sortClusterIds(clusters) {
  return [...new Set(clusters || [])].sort((a, b) => {
    const na = Number(a); const nb = Number(b);
    return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : String(a).localeCompare(String(b));
  }).map(String);
}

function summarize(pts) {
  const sorted = [...pts].sort((a, b) => a - b);
  const mean = pts.length ? pts.reduce((sum, value) => sum + value, 0) / pts.length : 0;
  const expressing = pts.length ? 100 * pts.filter(value => value > 0).length / pts.length : 0;
  return [median(sorted), mean, expressing, pts.length];
}

// One violin per condition inside each cluster, side by side, coloured by
// condition, so a change between conditions is visible cluster by cluster.
export function formatSplitViolinData(data) {
  if (!data || !Array.isArray(data.conditions)) return [];
  const { expression, clusters, conditions } = data;
  const uniqueClusters = sortClusterIds(clusters);
  const levels = [...new Set(conditions.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));
  const traces = [];
  levels.forEach((level, i) => {
    const color = COLORS[i % COLORS.length];
    const summary = { type: 'scatter', mode: 'markers', x: [], y: [], customdata: [], showlegend: false,
      offsetgroup: level, legendgroup: level, marker: { size: 1, opacity: 0 },
      hovertemplate: `<b>Cluster %{x} · ${level}</b><br>Median %{customdata[0]:.2f} · mean %{customdata[1]:.2f}<br>%{customdata[2]:.0f}% of %{customdata[3]:,} cells express<extra></extra>` };
    let first = true;
    uniqueClusters.forEach(cl => {
      const pts = expression.filter((_, idx) => String(clusters[idx]) === cl && conditions[idx] === level);
      if (!pts.length) return;
      // One trace per cluster and condition, so each violin is scaled to its
      // own cells; a single sharp peak elsewhere cannot squash the rest.
      traces.push({
        type: 'violin', x: pts.map(() => cl), y: pts, name: level, legendgroup: level, offsetgroup: level,
        scalegroup: `${level}::${cl}`, scalemode: 'width',
        showlegend: first, spanmode: 'hard', box: { visible: true }, meanline: { visible: true },
        line: { color }, fillcolor: color + '40', points: false, hoverinfo: 'skip',
      });
      first = false;
      const stats = summarize(pts);
      summary.x.push(cl); summary.y.push(stats[0]); summary.customdata.push(stats);
    });
    traces.push(summary);
  });
  return traces;
}

function formatFeaturePlot(data, theme) {
  if (!data || !data.u1) return [];
  // Draw the cells that make the most on top, so a few expressing cells are
  // not hidden under many that make none.
  const order = data.expression.map((_, index) => index).sort((x, y) => (data.expression[x] ?? 0) - (data.expression[y] ?? 0));
  const expression = order.map(index => data.expression[index]);
  const u1 = order.map(index => data.u1[index]);
  const u2 = order.map(index => data.u2[index]);
  // Theme-aware colorbar text; a fixed dark gray rendered at ~2.6:1 on the
  // light-mode transparent plot background.
  const colorbarText = theme === 'dark' ? '#94a3b8' : '#475569';
  // Cells that make none fade into the background; more is a stronger colour.
  const colorscale = theme === 'dark'
    ? [[0, '#334155'], [0.5, '#7c3aed'], [1, '#facc15']]
    : [[0, '#e2e8f0'], [0.5, '#6b8fd8'], [1, '#1e3a8a']];

  return [{
    type: 'scattergl',
    mode: 'markers',
    x: u1,
    y: u2,
    marker: {
      size: 4,
      color: expression,
      colorscale,
      showscale: true,
      colorbar: { thickness: 15, tickfont: { color: colorbarText } }
    },
    hovertemplate: `<b>${data.gene}</b><br>Expression: %{marker.color:.2f}<extra></extra>`
  }];
}

export default function GeneViewer({ datasetInfo, pipelineState, userEmail, objectId, callApi, theme, deploymentPolicy, onNavigateToUmap }) {
  const chart = usePlotGeometry();
  const [browserOpen, setBrowserOpen] = useState(false);
  const [savePanelOpen, setSavePanelOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeGene, setActiveGene] = useState(null);
  const [geneData, setGeneData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [viewMode, setViewMode] = useState('violin');
  const [splitByCondition, setSplitByCondition] = useState(false);
  const [expandedCats, setExpandedCats] = useState({ 'T cells': true });
  const [suggestions, setSuggestions] = useState([]);
  // Datasets made from several samples report each cell's condition.
  const canSplit = viewMode === 'violin' && Array.isArray(geneData?.conditions) && geneData.conditions.length > 0;
  const showSplit = canSplit && splitByCondition;
  const [error, setError] = useState(null);

  // All gene symbols from categories
  const listedGenes = Object.values(GENE_CATEGORIES).flat();
  const allGenes = [...new Set(listedGenes)];

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <BarChart3 size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
        </div>
      </div>
    );
  }

  const fetchGeneData = async (gene) => {
    setLoading(true);
    setError(null);
    try {
      const data = await readWhileBusy(callApi, `/gene-expression?gene=${encodeURIComponent(gene)}`, undefined, {}, { useCache: false });
      if (data.error) {
        setError(publicErrorMessage(data.error, 'Gene expression could not be loaded. Check the gene symbol and try again.'));
      } else {
        setGeneData(data);
        setActiveGene(gene);
      }
    } catch {
      setError("Failed to fetch gene data.");
    }
    setLoading(false);
  };

  const selectGene = (gene) => {
    setQuery(gene);
    setSuggestions([]);
    fetchGeneData(gene);
  };

  const handleSearch = (e) => {
    e.preventDefault();
    if (query.trim()) {
      fetchGeneData(query.trim().toUpperCase());
      setSuggestions([]);
    }
  };

  const handleQueryChange = (val) => {
    setQuery(val);
    if (val.length >= 2) {
      const matches = allGenes.filter(g => g.toLowerCase().startsWith(val.toLowerCase())).slice(0, 8);
      setSuggestions(matches);
    } else {
      setSuggestions([]);
    }
  };

  const toggleCategory = (cat) => {
    setExpandedCats(prev => ({ ...prev, [cat]: !prev[cat] }));
  };

  const isDark = theme === 'dark';
  const plotText = isDark ? '#94a3b8' : '#475569';
  const plotGrid = isDark ? '#334155' : '#d8e0ea';
  const hasUmap = hasUmapResult(pipelineState);

  return (
    <div className="h-full w-full flex flex-col lg:flex-row bg-background overflow-hidden">
      {/* Gene browser sidebar */}
      <div className="gene-browser w-full lg:w-64 border-b lg:border-b-0 lg:border-r border-border flex flex-col bg-surface flex-shrink-0">
        <div className="p-4 border-b border-border">
          <div className="flex items-center justify-between mb-3"><h3 className="text-sm font-bold text-text">Genes</h3><button type="button" className="lg:hidden text-sm text-primary min-h-10 px-2" aria-expanded={browserOpen} aria-controls="gene-category-browser" onClick={() => setBrowserOpen(open => !open)}>{browserOpen ? 'Hide categories' : 'Browse categories'}</button></div>
          <form onSubmit={handleSearch} className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              aria-label="Find a gene"
              value={query}
              onChange={e => handleQueryChange(e.target.value)}
              placeholder="Find a gene, e.g. CD3E"
              className="w-full bg-background border border-border rounded-lg py-2 pl-9 pr-3 text-sm text-text focus:outline-none focus:border-primary placeholder:text-slate-400"
            />
            {suggestions.length > 0 && (
              <div className="absolute top-full mt-1 left-0 right-0 bg-slate-800 border border-border rounded-lg overflow-hidden z-20 shadow-xl">
                {suggestions.map(g => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => selectGene(g)}
                    className="w-full text-left px-3 py-2 text-xs text-slate-300 hover:bg-primary/20 hover:text-primary font-mono"
                  >{g}</button>
                ))}
              </div>
            )}
          </form>
        </div>

        <div id="gene-category-browser" className={`gene-browser-body flex-1 overflow-y-auto custom-scrollbar p-2 ${browserOpen ? 'block' : 'hidden lg:block'}`}>
          {Object.entries(GENE_CATEGORIES).map(([cat, genes]) => (
            <div key={cat} className="mb-1">
              <button
                onClick={() => toggleCategory(cat)}
                aria-expanded={!!expandedCats[cat]} className="gene-category w-full flex items-center gap-2 px-2 py-1.5 text-xs font-bold text-slate-400 hover:text-text rounded hover:bg-white/5 transition-colors"
              >
                {expandedCats[cat] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span className="">{cat}</span>
                <span className="ml-auto text-slate-400 font-mono text-xs">{genes.length}</span>
              </button>
              {expandedCats[cat] && (
                <div className="flex flex-wrap gap-1 px-2 pb-2 pt-1">
                  {genes.map(g => (
                    <button
                      key={g}
                      onClick={() => selectGene(g)}
                      aria-pressed={activeGene === g} className={`gene-chip rounded font-medium transition-all border
                        ${activeGene === g 
                          ? 'bg-primary/20 border-primary text-primary' 
                          : 'bg-surface border-border text-textMuted hover:border-primary hover:text-text'}`}
                    >{g}</button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="p-3 border-t border-border text-xs text-slate-400 text-center">
          {allGenes.length} common blood-cell markers above{listedGenes.length > allGenes.length ? ' (some appear in more than one group)' : ''}. Any gene in the dataset can be searched.
        </div>
      </div>

      {/* Main plot area */}
      <div className="flex-1 min-w-0 flex flex-col px-4 py-6 sm:p-8 overflow-y-auto custom-scrollbar">
        <PageHeader title="Gene expression" description="See how much of one gene each cluster makes, or where on the UMAP map it is made." className="mb-6" actions={<>
          {activeGene && (
            <div className="flex flex-wrap shrink-0 items-center gap-2 sm:gap-3 max-w-full">
              <div className="flex flex-wrap shrink-0 bg-surface rounded-lg p-1 border border-border">
                <button 
                  onClick={() => setViewMode('violin')}
                  className={`px-4 py-2 rounded-md text-xs font-bold transition-all flex items-center gap-2 ${viewMode === 'violin' ? 'bg-primary text-white shadow' : 'text-textMuted hover:text-text'}`}
                >
                  <BarChart3 size={14} /> By cluster
                </button>
                <button 
                  onClick={() => setViewMode('feature')}
                  className={`px-4 py-2 rounded-md text-xs font-bold transition-all flex items-center gap-2 ${viewMode === 'feature' ? 'bg-primary text-white shadow' : 'text-textMuted hover:text-text'}`}
                >
                  <Layers size={14} /> On the map
                </button>
              </div>
              <button
                onClick={() => setSavePanelOpen(true)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-primary/50 text-primary hover:bg-primary/10 transition-colors text-xs font-bold"
              >
                <ImageDown size={14} /> Save figure
              </button>
            </div>
          )}
        </>} />

        {loading ? (
          <div className="flex-1 flex flex-col items-center justify-center space-y-4">
            <div className="flex gap-2">
              <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '0ms' }}></div>
              <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '150ms' }}></div>
              <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '300ms' }}></div>
            </div>
            <p className="text-textMuted font-medium animate-pulse">Loading {query}…</p>
          </div>
        ) : error ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center text-danger max-w-sm">
              <Play className="mx-auto mb-4 opacity-50 rotate-90" size={48} />
              <p className="font-bold">{error}</p>
              <p className="text-sm opacity-70 mt-2">Check the gene name. The map view also needs UMAP to have been run.</p>
            </div>
          </div>
        ) : !activeGene ? (
          <div className="flex-1 flex items-center justify-center ">
            <div className="text-center">
              <BarChart3 size={64} className="mx-auto mb-4 text-textMuted opacity-50" />
              <p className="text-xl font-semibold text-text tracking-tight">Pick a gene</p>
              <p className="text-sm text-textMuted mt-2">Search for one, or pick one from the marker lists (Browse categories on a small screen).</p>
            </div>
          </div>
        ) : viewMode === 'feature' && !hasUmap ? (
          <div className="flex-1 rounded-lg border border-border bg-surface/40">
            <UmapPrerequisiteNotice compact onNavigateToUmap={onNavigateToUmap} />
          </div>
        ) : (
          <div className="flex-1">
            <div className="card p-3 sm:p-6 bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <span className="text-lg font-semibold text-text">{activeGene}</span>
                {canSplit && (
                  <label className="inline-flex items-center gap-2 text-sm text-text">
                    <input type="checkbox" checked={splitByCondition} onChange={event => setSplitByCondition(event.target.checked)} />
                    Split each cluster by condition
                  </label>
                )}
              </div>
              <div ref={chart.ref} className="w-full h-[340px] sm:h-[440px]">
                <Plot 
                  preferSvg={viewMode === 'feature'}
                  data={viewMode === 'violin' ? (showSplit ? formatSplitViolinData(geneData) : formatViolinData(geneData)) : formatFeaturePlot(geneData, theme)}
                  layout={{
                    autosize: true,
                    paper_bgcolor: 'transparent',
                    plot_bgcolor: 'transparent',
                    font: { color: plotText, size: 12 },
                    margin: { l: 48, r: viewMode === 'feature' ? 64 : 12, t: 20, b: 64 },
                    hoverlabel: getPlotHoverStyle(theme),
                    ...(viewMode === 'violin' ? {
                      hovermode: 'x',
                      xaxis: { showgrid: false, title: { text: 'Cluster' }, automargin: true, showspikes: false, type: 'category',
                        categoryorder: 'array', categoryarray: sortClusterIds(geneData?.clusters) },
                      yaxis: { title: { text: 'Expression' }, automargin: true, gridcolor: plotGrid },
                      ...(showSplit ? {
                        violinmode: 'group', scattermode: 'group', violingap: 0.15, violingroupgap: 0, showlegend: true,
                        legend: { title: { text: 'Condition' }, orientation: 'h', x: 0, y: 1.12 },
                      } : { showlegend: false })
                    } : {
                      xaxis: { title: { text: 'UMAP 1' }, automargin: true, showgrid: false, zeroline: false, constrain: 'domain' },
                      yaxis: { title: { text: 'UMAP 2' }, automargin: true, showgrid: false, zeroline: false, scaleanchor: 'x', scaleratio: 1 },
                      showlegend: false
                    })
                  }}
                  config={{ responsive: true, displaylogo: false }}
                  className="w-full h-full"
                  useResizeHandler
                />
              </div>
            </div>
          </div>
        )}
      </div>
      <FigureSavePanel
        // Start the editor from what is on screen: a split view saves split by condition.
        key={showSplit ? 'split-condition' : 'plain'}
        initialParams={showSplit ? { split_by: 'condition' } : null}
        isOpen={savePanelOpen}
        onClose={() => setSavePanelOpen(false)}
        plotType={viewMode === 'violin' ? 'Violin' : 'FeaturePlot'}
        baseParams={{ features: activeGene ? [activeGene] : [], groupBy: 'seurat_clusters', groupCount: new Set(geneData?.clusters || []).size }}
        userEmail={userEmail || ''}
        objectId={objectId || ''}
        deploymentPolicy={deploymentPolicy}
      />
    </div>
  );
}
