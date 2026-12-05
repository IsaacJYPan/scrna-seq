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
  // A gene shown on the tissue replaces the group colours with expression.
  const [geneList, setGeneList] = useState([]);
  const [geneInput, setGeneInput] = useState('');
  const [geneData, setGeneData] = useState(null);
  const [geneStatus, setGeneStatus] = useState({ loading: false, error: null });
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
  const spatialGenes = (Array.isArray(data?.result?.spatial_genes) ? data.result.spatial_genes : [])
    .filter(entry => typeof entry?.gene === 'string');

  useEffect(() => {
    if (!sessionReady || !datasetInfo) return undefined;
    let live = true;
    callApi('/genes', {}, { useCache: false })
      .then(response => { if (live && Array.isArray(response?.genes)) setGeneList(response.genes); })
      .catch(() => {});
    return () => { live = false; };
  }, [callApi, sessionReady, datasetInfo, objectId]);

  useEffect(() => { setGeneData(null); setGeneStatus({ loading: false, error: null }); }, [objectId, rSessionId]);
  const shownGene = geneData?.gene || '';
  const showGene = async (requested, section = shownImage) => {
    const wanted = String(requested || '').trim();
    if (!wanted) { setGeneData(null); setGeneStatus({ loading: false, error: null }); return; }
    const gene = [...geneList, ...spatialGenes.map(entry => entry.gene)].find(item => item.toLowerCase() === wanted.toLowerCase());
    if (!gene) { setGeneStatus({ loading: false, error: `Gene "${wanted}" was not found.` }); return; }
    setGeneStatus({ loading: true, error: null });
    try {
      const imageQuery = section ? `&image=${encodeURIComponent(section)}` : '';
      const response = await callApi(`/feature-values?gene=${encodeURIComponent(gene)}&reduction=spatial${imageQuery}`,
        {}, { useCache: false });
      if (response?.error) throw new Error(response.error);
      setGeneData(response);
      setGeneInput(gene);
      setGeneStatus({ loading: false, error: null });
    } catch (error) {
      setGeneStatus({ loading: false, error: error?.message || 'The gene could not be shown. Try again.' });
    }
  };
  const changeSection = (next) => {
    setImage(next);
    if (shownGene) showGene(shownGene, next);
  };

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
  // Which clusters border each other on the tissue, from the spatial run:
  // permutation z-scores, positive when two clusters touch more than chance.
  const neighbourhood = data?.result?.neighbourhood;
  const neighbourGroups = typeof neighbourhood?.group_by === 'string' && neighbourhood.group_by !== 'seurat_clusters' ? neighbourhood.group_by : null;
  const neighbourhoodPlot = useMemo(() => {
    if (!neighbourhood || !Array.isArray(neighbourhood.clusters) || !Array.isArray(neighbourhood.z)) return null;
    // Cluster annotations are keyed by cluster number, so they only apply to the cluster view.
    const names = neighbourhood.clusters.map(name => (!neighbourGroups && annotations?.[String(name).replace('Cluster ', '')]) || name);
    const limit = Math.max(3, ...neighbourhood.z.flat().map(value => Math.abs(Number(value) || 0)));
    return {
      data: [{
        type: 'heatmap', x: names, y: names, z: neighbourhood.z,
        colorscale: [[0, '#2166ac'], [0.5, theme === 'dark' ? '#2a2f3a' : '#f7f7f7'], [1, '#b2182b']], zmin: -limit, zmax: limit,
        colorbar: { title: { text: 'z', side: 'right' }, thickness: 12, outlinewidth: 0 },
        hovertemplate: '%{y} next to %{x}<br>z = %{z:.1f}<extra></extra>',
      }],
      layout: {
        autosize: true, height: Math.min(520, 160 + names.length * 28),
        margin: { l: 90, r: 10, t: 10, b: 90 },
        paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
        font: { color: plotText, size: 12 },
        xaxis: { type: 'category', tickangle: -45 }, yaxis: { type: 'category', autorange: 'reversed' },
        hoverlabel: getPlotHoverStyle(theme),
      },
    };
  }, [neighbourhood, neighbourGroups, annotations, plotText, theme]);
  const geneTraces = useMemo(() => (geneData ? [{
    type: geneData.expression.length > 10000 ? 'scattergl' : 'scatter',
    mode: 'markers',
    x: geneData.u1, y: geneData.u2,
    marker: {
      size: geneData.expression.length > 20000 ? 3 : 5,
      color: geneData.expression, colorscale: 'Viridis', showscale: true,
      colorbar: { title: { text: geneData.gene, side: 'right' }, thickness: 12, outlinewidth: 0 },
    },
    hovertemplate: `<b>${geneData.gene}</b><br>Expression: %{marker.color:.2f}<extra></extra>`,
  }] : null), [geneData]);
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
      <PageHeader title="Tissue Map" description="Spots in their place on the tissue, coloured by cluster, another grouping or a gene." className="mb-6" />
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
            <Plot data={geneTraces || scatter.traces} layout={layout} useResizeHandler className="w-full h-full"
              config={{ displaylogo: false, responsive: true, modeBarButtonsToRemove: ['lasso2d', 'select2d'] }} />
          </div>
          <div className="card p-4 lg:w-72 flex flex-col">
            <h4 className="font-semibold border-b border-border pb-2 mb-3 text-text text-sm">{shownGene ? 'Gene expression' : 'Spot groups'}</h4>
            <p className="mb-3 text-xs text-textMuted">
              {result.n_cells.toLocaleString()} spots{result.sampled ? `, ${result.n_points.toLocaleString()} drawn` : ''}
            </p>
            {imageOptions.length > 1 && (
              <label className="mb-3 block text-xs font-medium text-textMuted">Section
                <select className="input mt-1 w-full text-sm" value={shownImage} onChange={event => changeSection(event.target.value)}>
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
            <form className="mb-3" onSubmit={event => { event.preventDefault(); showGene(geneInput); }}>
              <label className="block text-xs font-medium text-textMuted" htmlFor="tissue-gene">Show a gene</label>
              <div className="mt-1 flex gap-2">
                <input id="tissue-gene" className="input w-full text-sm" list="tissue-gene-list" value={geneInput}
                  placeholder="Gene name" onChange={event => setGeneInput(event.target.value)} />
                <button type="submit" className="btn btn-secondary text-sm" disabled={geneStatus.loading || !geneInput.trim()}>Show</button>
              </div>
              <datalist id="tissue-gene-list">
                {geneInput.length >= 2 && geneList
                  .filter(item => item.toLowerCase().startsWith(geneInput.toLowerCase())).slice(0, 20)
                  .map(item => <option key={item} value={item} />)}
              </datalist>
              {geneStatus.error && <p role="alert" className="mt-1 text-xs text-danger">{geneStatus.error}</p>}
              {shownGene && (
                <p className="mt-1 text-xs text-textMuted">
                  Showing {shownGene} expression.{' '}
                  <button type="button" className="underline" onClick={() => { setGeneData(null); setGeneInput(''); }}>Show groups</button>
                </p>
              )}
            </form>
            {spatialGenes.length > 0 && (
              <div className="mb-3">
                <p className="text-xs font-medium text-textMuted" title="Scored with Moran's I when the spatial pipeline ran: higher means neighbouring spots have similar expression.">Genes with a spatial pattern</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {spatialGenes.map(entry => (
                    <button key={entry.gene} type="button" aria-pressed={shownGene === entry.gene}
                      onClick={() => { setGeneInput(entry.gene); showGene(entry.gene); }}
                      className={`rounded border border-border px-1.5 py-0.5 text-xs hover:bg-white/5 ${shownGene === entry.gene ? 'bg-primary/10 ring-1 ring-primary' : ''}`}>
                      {entry.gene}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!shownGene && <p className="mb-2 text-xs text-textMuted">Click a group to show it over the others.</p>}
            {!shownGene && <div role="region" aria-label="Spot group counts" tabIndex={0} className="space-y-1.5 overflow-y-auto flex-1 custom-scrollbar rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              {scatter.legend.map((group, i) => (group.count === 0 ? null : (
                <button key={group.name} type="button" aria-pressed={highlight === i}
                  onClick={() => setHighlight(current => (current === i ? null : i))}
                  className={`flex w-full items-center gap-2 text-left text-xs p-1.5 rounded hover:bg-white/5 ${highlight === i ? 'bg-primary/10 ring-1 ring-primary' : ''} ${highlight !== null && highlight !== i ? 'opacity-50' : ''}`}>
                  <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: group.color }}></span>
                  <span className="text-text">{group.name}</span>
                  <span className="ml-auto text-textMuted font-mono">{group.count}</span>
                </button>
              )))}
            </div>}
          </div>
        </div>
      )}
      {result && neighbourhoodPlot && (
        <div className="card p-4 mt-4 shrink-0">
          <h4 className="font-semibold text-text text-sm">{neighbourGroups ? `Neighbouring ${neighbourGroups} groups` : 'Neighbouring clusters'}</h4>
          <p className="mt-1 mb-2 text-xs text-textMuted">
            How often spots of two {neighbourGroups ? 'groups' : 'clusters'} sit next to each other ({neighbourhood.k} nearest spots, within each section), compared with
            {' '}{neighbourhood.permutations} random shuffles of the labels. Red: they border each other more than chance; blue: less.
          </p>
          <Plot data={neighbourhoodPlot.data} layout={neighbourhoodPlot.layout} useResizeHandler className="w-full"
            config={{ displaylogo: false, responsive: true }} />
        </div>
      )}
    </div>
  );
}
