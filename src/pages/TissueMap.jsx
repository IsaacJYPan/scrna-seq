import React, { useEffect, useMemo, useState } from 'react';
import PageHeader from '../components/PageHeader';
import LiveUnavailable from '../components/LiveUnavailable';
import Plot, { getPlotHoverStyle } from '../components/Plot';
import { clusterPalette } from '../clusterColors';
import { useRestoredReduction } from '../hooks/useRestoredReduction';
import { categoryGridSize } from '../hooks/usePlotGeometry';
import { interleavedScatter, orderedGroupTraces } from './UMAPView';
import { responseError } from '../publicError';
import { readWhileBusy } from '../hooks/useObjectInfo';
import { friendlyColumnName } from '../columnLabels';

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
  // A region drawn with the lasso labels the spots inside it in a metadata
  // column, so markers and DE can compare it with the rest of the tissue.
  const [drawing, setDrawing] = useState(false);
  const [region, setRegion] = useState(null);
  const [regionName, setRegionName] = useState('');
  const [regionColumn, setRegionColumn] = useState('region');
  const [regionStatus, setRegionStatus] = useState({ saving: false, error: null, message: null });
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
  // A gene scored across several sections can look patterned only because one
  // section expresses more of it; its score inside the section on screen tells.
  const genesSection = typeof data?.result?.spatial_genes_section === 'string' ? data.result.spatial_genes_section : '';
  const flatInSection = entry => genesSection && Number.isFinite(entry.section_morans_i) && entry.section_morans_i < 0.1;
  const anyFlatInSection = spatialGenes.some(flatInSection);

  useEffect(() => {
    if (!sessionReady || !datasetInfo) return undefined;
    let live = true;
    readWhileBusy(callApi, '/genes', () => live, {}, { useCache: false })
      .then(response => { if (live && Array.isArray(response?.genes)) setGeneList(response.genes); })
      .catch(() => {});
    return () => { live = false; };
  }, [callApi, sessionReady, datasetInfo, objectId]);

  // The slide picture comes after the spots, so a slow or missing picture never
  // holds up the map. It stays while the colouring changes.
  const pictureKey = data?.result ? JSON.stringify([objectId, rSessionId, shownImage]) : '';
  const [picture, setPicture] = useState({ key: '', result: null });
  const [showPicture, setShowPicture] = useState(true);
  const pictureLoaded = picture.key === pictureKey;
  useEffect(() => {
    if (!pictureKey || pictureLoaded) return undefined;
    let live = true;
    const query = shownImage ? `?image=${encodeURIComponent(shownImage)}` : '';
    readWhileBusy(callApi, `/tissue-image${query}`, () => live, {}, { useCache: false })
      .then(response => {
        if (!live) return;
        const found = response?.result;
        const usable = found?.exists && typeof found.png_base64 === 'string' && found.width > 0 && found.height > 0;
        setPicture({ key: pictureKey, result: usable ? found : null });
      })
      .catch(() => { if (live) setPicture({ key: pictureKey, result: null }); });
    return () => { live = false; };
  }, [callApi, pictureKey, pictureLoaded, shownImage]);
  // Only the section on screen: another section's picture would not line up.
  const slide = pictureLoaded || (!pictureKey && picture.result) ? picture.result : null;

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
      const response = await readWhileBusy(callApi, `/feature-values?gene=${encodeURIComponent(gene)}&reduction=spatial${imageQuery}`,
        undefined, {}, { useCache: false });
      if (response?.error) throw responseError(response);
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

  const onSelected = (event) => {
    const lasso = event?.lassoPoints;
    if (!drawing || !lasso || !Array.isArray(lasso.x) || lasso.x.length < 3) return;
    setRegion({ x: lasso.x.map(Number), y: lasso.y.map(Number) });
    setRegionStatus({ saving: false, error: null, message: null });
  };
  const cancelRegion = () => { setRegion(null); setDrawing(false); setRegionName(''); };
  const saveRegion = async (event) => {
    event.preventDefault();
    if (!region || !regionName.trim() || !regionColumn.trim()) return;
    setRegionStatus({ saving: true, error: null, message: null });
    try {
      const response = await callApi('/add-region', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ column: regionColumn.trim(), label: regionName.trim(), x: region.x, y: region.y, image: shownImage || undefined }),
      }, { useCache: false });
      if (response?.error) throw responseError(response);
      setRegionStatus({ saving: false, error: null, message: response?.message || 'Region saved.', undoable: true });
      setRegion(null); setDrawing(false); setRegionName('');
      setColorOptions(options => (options.includes(response.column) ? options : [...options, response.column]));
      if (colorBy === response.column) restored.retry?.(); else setColorBy(response.column);
    } catch (error) {
      setRegionStatus({ saving: false, error: error?.message || 'The region could not be saved. Try again.', message: null });
    }
  };

  const undoRegion = async () => {
    setRegionStatus(status => ({ ...status, saving: true, error: null }));
    try {
      const response = await callApi('/undo-region', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }, { useCache: false });
      if (response?.error) throw responseError(response);
      setRegionStatus({ saving: false, error: null, message: response?.message || 'Region removed.' });
      if (response?.column_removed) {
        setColorOptions(options => options.filter(option => option !== response.column));
        if (colorBy === response.column) setColorBy('');
      } else if (colorBy === response?.column) {
        restored.retry?.();
      }
    } catch (error) {
      setRegionStatus({ saving: false, error: null, message: error?.message || 'The region could not be undone.' });
    }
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
  const [neighbourScope, setNeighbourScope] = useState('all');
  const pooledNeighbourhood = data?.result?.neighbourhood;
  const sectionNeighbourhood = Array.isArray(pooledNeighbourhood?.section?.z) ? pooledNeighbourhood.section : null;
  // The same test inside the section on screen, when the analysis has several.
  const neighbourhood = useMemo(() => (neighbourScope === 'section' && sectionNeighbourhood
    ? { ...pooledNeighbourhood, z: sectionNeighbourhood.z, permutations: sectionNeighbourhood.permutations }
    : pooledNeighbourhood), [neighbourScope, sectionNeighbourhood, pooledNeighbourhood]);
  const neighbourGroups = typeof neighbourhood?.group_by === 'string' && neighbourhood.group_by !== 'seurat_clusters' ? neighbourhood.group_by : null;
  const neighbourhoodPlot = useMemo(() => {
    if (!neighbourhood || !Array.isArray(neighbourhood.clusters) || !Array.isArray(neighbourhood.z)) return null;
    // Cluster annotations are keyed by cluster number, so they only apply to the cluster view.
    const allNames = neighbourhood.clusters.map(name => (!neighbourGroups && annotations?.[String(name).replace('Cluster ', '')]) || name);
    const allRows = neighbourhood.z.map(row => (Array.isArray(row) ? row : []).map(value => (typeof value === 'number' ? value : null)));
    // One section's view leaves out the groups it has no tested pairs for.
    const keep = allNames.map((_, index) => !neighbourhood.section || neighbourScope !== 'section' || allRows[index]?.some(value => value !== null));
    // R lists clusters as text (Cluster 0, 1, 10, 11, …); show them in number order.
    const order = allNames.map((_, index) => index).filter(index => keep[index])
      .sort((a, b) => (neighbourGroups ? 0 : String(neighbourhood.clusters[a]).localeCompare(String(neighbourhood.clusters[b]), undefined, { numeric: true })));
    const names = order.map(index => allNames[index]);
    const rows = order.map(index => order.map(column => allRows[index]?.[column] ?? null));
    const limit = Math.max(3, ...rows.flat().map(value => Math.abs(Number(value) || 0)));
    const size = categoryGridSize({ rows: names, columns: names, available: 760, minCell: 18, maxCell: 40, top: 10, right: 80, rotateColumns: true });
    return {
      data: [{
        // Pairs that never share a section come back empty and stay blank.
        type: 'heatmap', x: names, y: names, z: rows,
        colorscale: [[0, '#2166ac'], [0.5, theme === 'dark' ? '#2a2f3a' : '#f7f7f7'], [1, '#b2182b']], zmin: -limit, zmax: limit,
        colorbar: { title: { text: 'z', side: 'right' }, thickness: 12, outlinewidth: 0 },
        hovertemplate: '%{y} next to %{x}<br>z = %{z:.1f}<extra></extra>',
      }],
      layout: {
        autosize: false, width: size.width, height: size.height, margin: size.margin,
        paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
        font: { color: plotText, size: 12 },
        xaxis: { type: 'category', tickangle: -45 }, yaxis: { type: 'category', autorange: 'reversed' },
        hoverlabel: getPlotHoverStyle(theme),
      },
    };
  }, [neighbourhood, neighbourScope, neighbourGroups, annotations, plotText, theme]);
  const geneTraces = useMemo(() => (geneData ? [{
    type: geneData.expression.length > 10000 ? 'scattergl' : 'scatter',
    mode: 'markers',
    x: geneData.u1, y: geneData.u2,
    marker: {
      size: geneData.expression.length > 20000 ? 3 : 5,
      color: geneData.expression, colorscale: 'Viridis', showscale: true,
      // Several sections share one scale (the gene's highest value on any of
      // them), so the same colour means the same level on every section.
      ...(imageOptions.length > 1 && Number(geneData.scale_max) > 0 ? { cmin: 0, cmax: Number(geneData.scale_max) } : {}),
      colorbar: { title: { text: geneData.gene, side: 'right' }, thickness: 12, outlinewidth: 0 },
    },
    hovertemplate: `<b>${geneData.gene}</b><br>Expression: %{marker.color:.2f}<extra></extra>`,
  }] : null), [geneData, imageOptions.length]);
  const layout = useMemo(() => ({
    autosize: true,
    uirevision: 'tissue',
    margin: { l: 10, r: 10, t: 10, b: 10 },
    paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
    font: { color: plotText, size: 12 },
    // Image rows grow downwards, so the y axis is reversed to match the slide.
    xaxis: { visible: false, constrain: 'domain' },
    yaxis: { visible: false, autorange: 'reversed', scaleanchor: 'x', scaleratio: 1 },
    images: slide && showPicture ? [{
      source: `data:image/png;base64,${slide.png_base64}`, layer: 'below',
      xref: 'x', yref: 'y', x: 0, y: 0, xanchor: 'left', yanchor: 'top',
      sizex: slide.width, sizey: slide.height, sizing: 'stretch',
    }] : [],
    showlegend: false,
    hovermode: 'closest',
    hoverlabel: getPlotHoverStyle(theme),
    dragmode: drawing ? 'lasso' : 'zoom',
  }), [plotText, theme, drawing, slide, showPicture]);

  if (!data && (liveUnavailable || liveReopening || uploadedOnly)) {
    return <LiveUnavailable reopening={liveReopening} uploadedOnly={uploadedOnly} onOpenTab={setActiveTab} />;
  }

  const result = data?.result;
  return (
    <div className="page-scroll flex flex-col custom-scrollbar">
      <PageHeader title="Tissue Map" description="Spots in their place on the tissue, coloured by cluster, another grouping or a gene." className="mb-6" />
      {restored.error && <div role="alert" className="card p-4 mb-4 text-left text-sm text-danger">
        {restored.error}{' '}<button type="button" onClick={restored.retry} className="inline underline">Try again</button>
      </div>}
      {restored.missing && !restored.error && (
        <div className="card p-6 text-sm text-textMuted">
          This analysis has no tissue image. Run the spatial pipeline on a Visium or Visium HD dataset from Pipelines, then open its result here.
          <div className="mt-3"><button type="button" className="btn btn-secondary" onClick={() => setActiveTab?.('pipeline-manager')}>Open Pipelines</button></div>
        </div>
      )}
      {restored.loading && !result && <div className="card p-6 text-sm text-textMuted" role="status">Loading tissue positions…</div>}
      {!result && !restored.loading && !restored.error && !restored.missing && (
        <div className="card p-6 text-sm text-textMuted" role="status">
          {datasetInfo ? 'Waiting for the analysis to open. If this does not change, open the result again from Projects.' : 'Select a spatial result in Projects to see its tissue map.'}
          <div className="mt-3"><button type="button" className="btn btn-secondary" onClick={() => setActiveTab?.('workspace')}>Open Projects</button></div>
        </div>
      )}
      {result && (
        <div className="flex flex-col lg:flex-row gap-4 min-h-[480px] flex-1">
          <div className="card relative flex-1 min-h-[420px] p-2">
            <Plot data={geneTraces || scatter.traces} layout={layout} useResizeHandler className="w-full h-full"
              onSelected={onSelected}
              config={{ displaylogo: false, responsive: true, modeBarButtonsToRemove: ['lasso2d', 'select2d'] }} />
            <div className="absolute left-3 top-3 flex items-center gap-2">
              {!drawing && <button type="button" className="btn btn-secondary text-xs" onClick={() => { setDrawing(true); setRegionStatus({ saving: false, error: null, message: null }); }}>Draw a region</button>}
              {drawing && !region && <span className="rounded bg-surface/90 px-2 py-1 text-xs text-text shadow">Drag around the spots to label. <button type="button" className="underline" onClick={cancelRegion}>Cancel</button></span>}
            </div>
            {region && (
              <form onSubmit={saveRegion} className="absolute right-3 top-12 w-72 rounded-lg border border-border bg-surface p-3 shadow-lg">
                <p className="text-sm font-semibold text-text">Name this region</p>
                <label className="mt-2 block text-xs font-medium text-textMuted" htmlFor="region-name">Region name</label>
                <input id="region-name" className="input mt-1 w-full text-sm" value={regionName} maxLength={64} autoFocus
                  placeholder="e.g. Tumour edge" onChange={event => setRegionName(event.target.value)} />
                <label className="mt-2 block text-xs font-medium text-textMuted" htmlFor="region-column">Save in column</label>
                <input id="region-column" className="input mt-1 w-full text-sm" value={regionColumn} maxLength={64}
                  onChange={event => setRegionColumn(event.target.value)} />
                <p className="mt-1 text-xs text-textMuted">Spots outside every region in this column are labelled Outside.</p>
                {regionStatus.error && <p role="alert" className="mt-1 text-xs text-danger">{regionStatus.error}</p>}
                <div className="mt-3 flex justify-end gap-2">
                  <button type="button" className="btn btn-secondary text-xs" onClick={cancelRegion}>Cancel</button>
                  <button type="submit" className="btn btn-primary text-xs" disabled={regionStatus.saving || !regionName.trim() || !regionColumn.trim()}>
                    {regionStatus.saving ? 'Saving…' : 'Save region'}
                  </button>
                </div>
              </form>
            )}
            {regionStatus.message && !region && (
              <p role="status" className="absolute bottom-3 left-3 rounded bg-surface/90 px-2 py-1 text-xs text-text shadow">
                <span>{regionStatus.message}</span>
                {regionStatus.undoable && (
                  <button type="button" className="ml-2 underline disabled:opacity-60" disabled={regionStatus.saving} onClick={undoRegion}>Undo</button>
                )}
              </p>
            )}
          </div>
          <div className="card p-4 lg:w-72 flex flex-col overflow-y-auto custom-scrollbar">
            <h4 className="font-semibold border-b border-border pb-2 mb-3 text-text text-sm">{shownGene ? 'Gene expression' : 'Spot groups'}</h4>
            <p className="mb-3 text-xs text-textMuted">
              {result.n_cells.toLocaleString()} spots{result.sampled ? `, ${result.n_points.toLocaleString()} drawn` : ''}
            </p>
            {slide && (
              <label className="mb-3 flex items-center gap-2 text-xs font-medium text-textMuted">
                <input type="checkbox" checked={showPicture} onChange={event => setShowPicture(event.target.checked)} />
                Show the tissue image
              </label>
            )}
            {pictureLoaded && !slide && <p className="mb-3 text-xs text-textMuted">This result has no tissue image to show behind the spots.</p>}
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
                  {colorOptions.map(column => <option key={column} value={column}>{friendlyColumnName(column) || column}</option>)}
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
                  Showing {shownGene} expression{imageOptions.length > 1 && Number(geneData?.scale_max) > 0 ? ', on one colour scale for all sections' : ''}.{' '}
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
                      title={Number.isFinite(entry.section_morans_i) ? `Moran's I ${entry.morans_i} across sections, ${entry.section_morans_i} in ${genesSection}` : undefined}
                      onClick={() => { setGeneInput(entry.gene); showGene(entry.gene); }}
                      className={`rounded border px-1.5 py-0.5 text-xs hover:bg-white/5 ${flatInSection(entry) ? 'border-dashed border-border text-textMuted' : 'border-border'} ${shownGene === entry.gene ? 'bg-primary/10 ring-1 ring-primary' : ''}`}>
                      {entry.gene}
                    </button>
                  ))}
                </div>
                {anyFlatInSection && (
                  <p className="mt-1 text-xs text-textMuted" title={`Dashed genes show no pattern within ${genesSection}, only in other sections or between them.`}>Dashed: no pattern in this section.</p>
                )}
              </div>
            )}
            {!shownGene && <p className="mb-2 text-xs text-textMuted">Click a group to show it over the others.</p>}
            {!shownGene && <div role="region" aria-label="Spot group counts" tabIndex={0} className="space-y-1.5 overflow-y-auto flex-1 min-h-[7rem] custom-scrollbar rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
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
          {sectionNeighbourhood && (
            <div className="mt-2 flex w-fit rounded border border-border p-0.5 text-xs" role="group" aria-label="Neighbourhood sections">
              {[['all', 'All sections'], ['section', 'This section']].map(([value, label]) => (
                <button key={value} type="button" aria-pressed={neighbourScope === value}
                  className={`rounded px-2.5 py-1 ${neighbourScope === value ? 'bg-primary text-white' : 'text-textMuted hover:text-text'}`}
                  onClick={() => setNeighbourScope(value)}>{label}</button>
              ))}
            </div>
          )}
          <p className="mt-1 mb-2 text-xs text-textMuted">
            How often spots of two {neighbourGroups ? 'groups' : 'clusters'} sit next to each other ({neighbourhood.k} nearest spots, {neighbourScope === 'section' && sectionNeighbourhood ? `in ${sectionNeighbourhood.image} only` : 'within each section'}), compared with
            {' '}{neighbourhood.permutations} random shuffles of the labels. Red: they border each other more than chance; blue: less; blank: {neighbourScope === 'section' && sectionNeighbourhood ? 'a group is not in this section, or one group fills it' : 'never in the same section'}.
          </p>
          <div className="overflow-x-auto">
            <Plot data={neighbourhoodPlot.data} layout={neighbourhoodPlot.layout} className="mx-auto"
              style={{ width: neighbourhoodPlot.layout.width, height: neighbourhoodPlot.layout.height }}
              config={{ displaylogo: false }} />
          </div>
        </div>
      )}
    </div>
  );
}
