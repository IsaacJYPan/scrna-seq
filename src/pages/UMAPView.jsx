import { GroupInspector, CameraDownload } from './MapTools';
import DetailsPopover from '../components/DetailsPopover';
import PageHeader from '../components/PageHeader';
import NextStepButton from '../components/NextStepButton';
import { clusterPalette } from '../clusterColors';
import React, { useState, useCallback, useEffect } from 'react';
import { Layers, Info, SlidersHorizontal, AlertTriangle, ImageDown, FileText } from 'lucide-react';
import LiveUnavailable from '../components/LiveUnavailable';
import Plot, { getPlotHoverStyle, supportsWebGL } from '../components/Plot';
import { useTabParams } from '../hooks/useTabParams';
import { effectivePcaDims } from '../pipelines/pcaDims';
import { usePipelineStep } from '../hooks/usePipelineStep';
import FigureSavePanel from '../components/FigureSavePanel';
import { isTransientComputeBusy } from '../publicError';
import { useRestoredReduction } from '../hooks/useRestoredReduction';
import { friendlyColumnName } from '../columnLabels';

function Map3D({ visible, graphRef, onClick, ...props }) {
  // Plotly can report a 3D point on press, before a rotation has begun.
  // Commit the pick only once the pointer is released without dragging.
  const press = React.useRef(null);
  const hovered = React.useRef(null);
  const move = event => {
    const start = press.current;
    if (start && (event.pointerId !== start.id ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5)) press.current = null;
  };
  const [stage, setStage] = useState('loading');
  const [hint, setHint] = useState(false);
  useEffect(() => {
    if (!visible || stage !== 'ready') return;
    try {
      if (sessionStorage.getItem('umap-rotation-hint')) return;
      sessionStorage.setItem('umap-rotation-hint', 'seen');
    } catch { /* Storage can be unavailable in private windows. */ }
    setHint(true);
    const timer = setTimeout(() => setHint(false), 3500);
    return () => { clearTimeout(timer); setHint(false); };
  }, [stage, visible]);
  return <div className="absolute inset-0"
    onPointerDownCapture={event => {
      press.current = event.isPrimary && event.button === 0
        ? { id: event.pointerId, x: event.clientX, y: event.clientY,
            pick: event.target.closest('.modebar') ? null : hovered.current } : null;
    }}
    onPointerMoveCapture={move}
    onPointerCancelCapture={() => { press.current = null; }}
    onPointerLeave={() => { press.current = null; hovered.current = null; }}
    onPointerUpCapture={event => {
      move(event);
      const start = press.current;
      press.current = null;
      if (start?.pick) onClick(start.pick);
    }}>
    <Plot {...props}
      onHover={event => { hovered.current = event; }}
      onUnhover={() => { hovered.current = null; }}
      onClick={event => { if (press.current) press.current.pick = event; }}
      onInitialized={(_, graph) => { graphRef.current = graph; setStage('ready'); }} onUpdate={() => setStage('ready')} onError={() => setStage('failed')} />
    {stage !== 'ready' && <div role="status" className="absolute inset-0 z-10 grid place-items-center bg-surface text-sm text-textMuted">
      {stage === 'loading' ? 'Rendering 3D map…' : 'Unable to render the 3D map. Switch to 2D or try again.'}
    </div>}
    {hint && <span className="pointer-events-none absolute bottom-3 left-3 rounded bg-surface/90 px-2 py-1 text-xs text-textMuted shadow">Drag to rotate</span>}
  </div>;
}

const hiddenSceneAxis = { showgrid: false, zeroline: false, showticklabels: false, showspikes: false, showbackground: false, title: { text: '' } };

// Colour follows the group name, not the order a result happened to list its
// groups in, so a cluster keeps its colour across 2D, 3D and saved results and
// the legend reads 0, 1, 2 ... 10.
export function orderedGroupTraces(traces) {
  return [...(traces || [])].sort((a, b) => String(a?.name ?? '').localeCompare(String(b?.name ?? ''), undefined, { numeric: true }));
}

const MUTED_POINT = '#cbd5e1';

// One scatter for all groups, drawn in a fixed shuffled order. Drawing each
// group as its own trace puts the last group on top, so with conditions or
// samples (which overlap in the embedding) one of them hides the others.
// A highlighted group is drawn last, in colour, over the rest in grey.
export function interleavedScatter(groups, { colours, names, highlight = null, three = false, svg = false, size = 4, hoverStyle } = {}) {
  const legend = groups.map((group, i) => ({ name: names[i], color: colours[i], count: group.summary?.cells ?? (group.x?.length || 0), ...(group.summary ? { summary: group.summary } : {}) }));
  const points = [];
  groups.forEach((group, g) => {
    const n = group.x?.length || 0;
    for (let i = 0; i < n; i += 1) points.push([g, i]);
  });
  // Deterministic Fisher-Yates (mulberry32), so a redraw never reshuffles.
  let seed = 0x9e3779b9;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = points.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [points[i], points[j]] = [points[j], points[i]];
  }
  const build = (subset, colourOf, name) => {
    const trace = {
      x: subset.map(([g, i]) => groups[g].x[i]),
      y: subset.map(([g, i]) => groups[g].y[i]),
      ...(three ? { z: subset.map(([g, i]) => groups[g].z[i]) } : {}),
      customdata: subset.map(([g]) => g),
      text: subset.map(([g]) => names[g]),
      mode: 'markers',
      type: three ? 'scatter3d' : svg ? 'scatter' : 'scattergl',
      name,
      marker: { size, color: subset.map(([g]) => colourOf(g)), opacity: 1 },
      hovertemplate: '<b>%{text}</b><extra></extra>',
      ...(hoverStyle ? { hoverlabel: hoverStyle } : {}),
    };
    return trace;
  };
  if (highlight === null || highlight < 0 || highlight >= groups.length) {
    return { legend, traces: points.length ? [build(points, (g) => colours[g], 'cells')] : [] };
  }
  const rest = points.filter(([g]) => g !== highlight);
  const chosen = points.filter(([g]) => g === highlight);
  return { legend, traces: [build(rest, () => MUTED_POINT, 'other cells'), build(chosen, () => colours[highlight], names[highlight])] };
}


export default function UMAPView({ callApi, datasetInfo, pcaProvId, clusterProvId, openProvenance, pipelineState, rSessionId, sessionReady, userEmail, objectId, currentWs, activeProjectSeed, theme, deploymentPolicy, liveUnavailable, liveReopening, uploadedOnly, setActiveTab }) {

  const [savePanelOpen, setSavePanelOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const isPbmcTutorial = datasetInfo?.source === 'pbmc3k_demo' || datasetInfo?.metadata?.sourceType === 'pbmc3k_demo';
  const umapSeed = activeProjectSeed || (isPbmcTutorial ? 42 : '');

  // Persisted parameters
  const [params, setParam, setParams] = useTabParams('umap', userEmail, objectId, {
    nComponents: 2,
    nNeighbors: 30,
    minDist: 0.3,
  });
  const { nComponents: storedNComponents, nNeighbors: storedNNeighbors, minDist: storedMinDist } = params;
  const [nNeighborsInput, setNNeighborsInput] = useState(String(storedNNeighbors));
  const [minDistInput, setMinDistInput] = useState(String(storedMinDist));
  // Plotly's scatter3d renderer has no SVG equivalent. Never mount or request
  // it in a renderer without WebGL; a saved 3D preference safely falls back to
  // the usable 2D view instead.
  const canUse3D = React.useMemo(() => supportsWebGL(), []);
  const nComponents = canUse3D ? storedNComponents : 2;
  // dims defaults to the PC count used for clustering (from pipelineState)
  const [pcaParams] = useTabParams('pca', userEmail, objectId, { npcs: 50, dims: '' });
  const [clusterParams] = useTabParams('cluster', userEmail, objectId, { dimsOverride: '' });
  const defaultDims = effectivePcaDims({
    override: clusterParams.dimsOverride,
    pcaDims: pcaParams.dims,
    fallback: isPbmcTutorial ? 10 : 15,
  });
  const [dims, setDims] = useState(defaultDims);
  const [dimsInput, setDimsInput] = useState(String(defaultDims));
  useEffect(() => setDims(defaultDims), [defaultDims]);
  const parsedNNeighbors = Number(nNeighborsInput);
  const parsedMinDist = Number(minDistInput);
  const parsedDims = Number(dimsInput);
  const nNeighborsValid = Number.isInteger(parsedNNeighbors) && parsedNNeighbors >= 2 && parsedNNeighbors <= 100;
  const minDistValid = minDistInput.trim() !== '' && Number.isFinite(parsedMinDist) && parsedMinDist >= 0 && parsedMinDist <= 1;
  const dimsValid = Number.isInteger(parsedDims) && parsedDims >= 1 && parsedDims <= 100;
  const umapValidationError = !nNeighborsValid
    ? 'Number of neighbors must be a whole number from 2 to 100.'
    : !minDistValid
      ? 'Minimum distance must be from 0 to 1.'
      : !dimsValid
        ? 'Input dimensions must be a whole number from 1 to 100.'
        : null;
  // An invalid value must stay visible so it can be corrected.
  const showSettings = settingsOpen || Boolean(umapValidationError);
  const nNeighbors = nNeighborsValid ? parsedNNeighbors : storedNNeighbors;
  const minDist = minDistValid ? parsedMinDist : storedMinDist;
  const currentDims = dimsValid ? parsedDims : dims;
  const [base64Image, setBase64Image] = useState(null);
  const [loadingBase64, setLoadingBase64] = useState(false);
  const cellCount = Number(datasetInfo?.cells) || 0;
  // SVG is more portable and produces deterministic publication/acceptance
  // captures for ordinary datasets. Reserve WebGL for the range where it
  // materially improves interaction; render a server-side image when a large
  // dataset is opened in a renderer without dependable WebGL.
  const useSvg2D = cellCount <= 10000 || !canUse3D;
  const isHighPerfMode = cellCount > 50000 || (!canUse3D && cellCount > 10000);
  const umapParentIds = React.useMemo(
    () => [pcaProvId, pipelineState?.cluster ? clusterProvId : null].filter(Boolean),
    [pcaProvId, clusterProvId, pipelineState?.cluster]
  );

  // Pipeline step hook for state and cache-checking
  const { running, error, setResult, runStep } = usePipelineStep({
    callApi,
    endpoint: `/umap?dims=${currentDims}&n_components=${nComponents}&n_neighbors=${nNeighbors}&min_dist=${minDist}&seed=${umapSeed}`,
    ipcContext: {
      operation: 'umap',
      step: 'umap',
      parentIds: umapParentIds,
      useCache: true,
      cacheParams: { type: 'umap', dims: currentDims, n_components: nComponents, n_neighbors: nNeighbors, min_dist: minDist, seed: umapSeed || 'random' }
    },
    readyToHydrate: !!(datasetInfo && pipelineState?.pca),
    sessionReady,
    rSessionId,
    autoHydrate: false // Existing reductions are inspected through a read-only route.
  });

  // Camera preferences may be local; reduction existence comes from R.
  const [params2, setParam2] = useTabParams('umap_meta', userEmail, objectId, { camera3D: null });

  useEffect(() => {
    if (!canUse3D && storedNComponents === 3) {
      setParam('nComponents', 2);
    }
  }, [canUse3D, storedNComponents, setParam]);

  // Bug A fix: keep the debounce timer in its own ref (not on cameraRef itself).
  // cameraRef holds the latest camera position for the debounce closure.
  const cameraRef = React.useRef(params2.camera3D || null);
  const debounceRef = React.useRef(null);

  // The initial camera is set ONCE from localStorage and never changes during the session.
  // Plotly's uirevision then owns the camera state — we never feed it back in.
  // This prevents both the jitter (no re-renders during drag) and the 2D↔3D toggle
  // angle shift (Plotly keeps its own state while the div stays mounted).
  const initialCamera3D = React.useRef(params2.camera3D || null);


  // Keep dims in sync if the user re-clusters with different dims
  useEffect(() => {
    if (pipelineState?.clusterDims) {
      setDims(pipelineState.clusterDims);
    }
  }, [pipelineState?.clusterDims]);

  useEffect(() => setNNeighborsInput(String(storedNNeighbors)), [storedNNeighbors]);
  useEffect(() => setMinDistInput(String(storedMinDist)), [storedMinDist]);
  useEffect(() => setDimsInput(String(dims)), [dims]);

  // In-memory UI cache dictionary to enable zero-latency dimension toggling
  const [cachedDims, setCachedDims] = useState({});
  // Colour the embedding by the current identities or by a metadata column
  // such as sample_id or condition (to check for batch structure).
  const [colorBy, setColorBy] = useState('');
  const contextKey = JSON.stringify([userEmail, objectId, rSessionId, sessionReady, colorBy]);
  const runGeneration = React.useRef(0);
  const currentReductionComponents = React.useRef(null);
  const settingsKeyFor = (values) => JSON.stringify([values.dims, values.nNeighbors, values.minDist, umapSeed, rSessionId, pcaProvId, clusterProvId]);
  const settingsKey = settingsKeyFor({
    dims: dimsValid ? parsedDims : dimsInput,
    nNeighbors: nNeighborsValid ? parsedNNeighbors : nNeighborsInput,
    minDist: minDistValid ? parsedMinDist : minDistInput,
  });
  useEffect(() => {
    // Drop in-memory UI cache if clustering parameters change
    setCachedDims({});
  }, [pipelineState?.clusterDims, pipelineState?.clusterCount]);

  const { invalidate: invalidateRestored, ...restored } = useRestoredReduction({
    callApi, reduction: 'umap', contextKey, groupBy: colorBy,
    enabled: !!(datasetInfo && (pipelineState?.pca || pipelineState?.umap) && sessionReady),
    onReset: () => {
      runGeneration.current += 1;
      currentReductionComponents.current = null;
      setCachedDims({}); setResult(null); setBase64Image(null);
    },
    onResult: (data) => {
      const actualComponents = Number(data.result.n_components) || 2;
      const viewComponents = !canUse3D && actualComponents === 3 ? 2 : actualComponents;
      currentReductionComponents.current = viewComponents;
      const settings = data.result.settings || {};
      const restoredDims = Number(settings.dims) || dims;
      const restoredNeighbors = Number(settings.n_neighbors) || nNeighbors;
      const restoredMinDist = Number.isFinite(settings.min_dist) ? settings.min_dist : minDist;
      setDims(restoredDims);
      setDimsInput(String(restoredDims));
      setNNeighborsInput(String(restoredNeighbors));
      setMinDistInput(String(restoredMinDist));
      setParams(previous => ({ ...previous, nComponents: viewComponents,
        nNeighbors: restoredNeighbors, minDist: restoredMinDist }));
      const restoredKey = settingsKeyFor({ dims: restoredDims, nNeighbors: restoredNeighbors, minDist: restoredMinDist });
      setCachedDims(previous => ({ ...previous, [viewComponents]: { ...data, contextKey, settingsKey: restoredKey,
        projectedFrom3D: actualComponents === 3 && !canUse3D } }));
      setResult(data);
    }
  });
  // A 3D view computed beside the 2D embedding is stored separately; restore
  // it too so switching to 3D does not ask for a recompute.
  useRestoredReduction({
    callApi, reduction: 'umap3d', contextKey, groupBy: colorBy,
    enabled: !!(canUse3D && datasetInfo && pipelineState?.umap && sessionReady),
    onResult: (data) => {
      if (Number(data.result?.n_components) !== 3) return;
      const settings = data.result.settings || {};
      const restoredKey = settingsKeyFor({ dims: Number(settings.dims) || dims,
        nNeighbors: Number(settings.n_neighbors) || nNeighbors,
        minDist: Number.isFinite(settings.min_dist) ? settings.min_dist : minDist });
      setCachedDims(previous => (previous[3] ? previous : { ...previous, 3: { ...data, contextKey, settingsKey: restoredKey } }));
    },
  });

  const runUMAP = useCallback(async () => {
    if (umapValidationError) return;
    const runDims = parsedDims;
    const runNeighbors = parsedNNeighbors;
    const runMinDist = parsedMinDist;
    setDims(runDims);
    setParams(previous => ({ ...previous, nNeighbors: runNeighbors, minDist: runMinDist }));
    invalidateRestored();
    const generation = ++runGeneration.current;
    const requestedComponents = nComponents;
    const nc = !canUse3D && requestedComponents === 3 ? 2 : requestedComponents;
    const ep = `/umap?dims=${runDims}&n_components=${nc}&n_neighbors=${runNeighbors}&min_dist=${runMinDist}&seed=${umapSeed}`;
    const ipc = {
      operation: 'umap',
      step: 'umap',
      parentIds: umapParentIds,
      useCache: true,
      cacheParams: { type: 'umap', dims: runDims, n_components: nc, n_neighbors: runNeighbors, min_dist: runMinDist, seed: umapSeed || 'random' }
    };

    let data = null;
    const attempts = 3;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      data = await runStep(false, ep, ipc);
      if (generation !== runGeneration.current) return;
      if (!isTransientComputeBusy(data?.error) || attempt + 1 >= attempts) break;
      await new Promise(resolve => window.setTimeout(resolve, 500 * (attempt + 1)));
    }

    if (data?.result) {
      currentReductionComponents.current = nc;
      setCachedDims(prev => ({ ...prev, [nc]: { ...data, settingsKey, contextKey } }));
    }
  }, [runStep, parsedDims, parsedNNeighbors, parsedMinDist, nComponents, umapSeed, umapParentIds, canUse3D, settingsKey, contextKey, invalidateRestored, umapValidationError, setParams]);

  const is2D = nComponents === 2;

  // Derive Plotly traces from cached results (memoized to prevent jitter on state updates)
  const annotationsStr = JSON.stringify(currentWs?.annotations || {});
  const activeAnnotations = React.useMemo(() => JSON.parse(annotationsStr), [annotationsStr]);

  // Clicking a group in the side list highlights it over the rest.
  const [highlight, setHighlight] = useState(null);
  const graphRef = React.useRef(null);
  useEffect(() => { setHighlight(null); }, [contextKey, nComponents]);
  const pickGroup = useCallback(event => {
    const index = event.points?.[0]?.customdata;
    if (Number.isInteger(index)) setHighlight(index);
  }, []);
  const scatterFor = React.useCallback((dataObj, three) => {
    const groups = dataObj?.result?.trace_data ? orderedGroupTraces(dataObj.result.trace_data) : [];
    const names = groups.map((trace) => {
      const safeName = String(trace.name || '');
      const originalId = safeName.replace('Cluster ', '');
      return (!colorBy && activeAnnotations[originalId]) || trace.name;
    });
    return interleavedScatter(groups, {
      colours: clusterPalette(groups.length), names, highlight, three, svg: useSvg2D,
      size: three ? 3 : 4, hoverStyle: getPlotHoverStyle(theme),
    });
  }, [activeAnnotations, highlight, useSvg2D, theme, colorBy]);
  const scatter2D = React.useMemo(() => scatterFor(cachedDims[2], false), [cachedDims, scatterFor]);
  const scatter3D = React.useMemo(() => scatterFor(cachedDims[3], true), [cachedDims, scatterFor]);
  const traces2D = scatter2D.traces;
  const traces3D = scatter3D.traces;

  // Traces corresponding to the actively viewed dimension
  const activeTraces = is2D ? traces2D : traces3D;
  const activeLegend = is2D ? scatter2D.legend : scatter3D.legend;
  const displayedResult = cachedDims[nComponents]?.contextKey === contextKey ? cachedDims[nComponents] : null;
  const result = displayedResult;
  const pointsOnly = !activeLegend.every(group => group.summary) &&
    (result?.result?.sampled || result?.result?.clusters_truncated);
  const total = (!pointsOnly && result?.result?.n_cells) || activeLegend.reduce((sum, group) => sum + group.count, 0);
  // The empty plot offers its own compute button; the header one would repeat it.
  const showEmptyCompute = !result && !running && !restored.loading && !!pipelineState?.pca && !restored.error;
  const resultNComponents = result ? nComponents : null;
  const settingsChanged = !!displayedResult && displayedResult.settingsKey !== settingsKey;
  const [colorOptions, setColorOptions] = useState([]);
  const offeredColumns = displayedResult?.result?.group_by_options;
  useEffect(() => {
    if (Array.isArray(offeredColumns)) setColorOptions(offeredColumns.filter(value => typeof value === 'string'));
  }, [offeredColumns]);

  // Fetch base64 fallback for large datasets
  useEffect(() => {
    let active = true;
    if (result && isHighPerfMode && nComponents === 2) {
      setLoadingBase64(true);
      callApi('/render-plot-base64', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plot_type: 'UMAP', width: 8, height: 6, res: 200, ...(colorBy ? { group_by: colorBy } : {}) })
      })
      .then(data => {
        if (!active) return;
        if (data.result?.base64) setBase64Image(data.result.base64);
        setLoadingBase64(false);
      })
      .catch(() => { if (active) setLoadingBase64(false); });
    }
    return () => { active = false; };
  }, [result, isHighPerfMode, nComponents, callApi, colorBy]);

  const isDark = theme === 'dark';
  const plotText = isDark ? '#94a3b8' : '#475569';
  const layout2D = React.useMemo(() => ({
    autosize: true,
    uirevision: 'true',
    margin: { l: 50, r: 20, t: 10, b: 50 },
    paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
    font: { color: plotText, size: 12 },
    xaxis: { title: { text: 'UMAP 1' }, automargin: true, showgrid: false, zeroline: false, constrain: 'domain' },
    yaxis: { title: { text: 'UMAP 2' }, automargin: true, showgrid: false, zeroline: false, scaleanchor: 'x', scaleratio: 1 },
    showlegend: false,
    hovermode: 'closest',
    hoverlabel: getPlotHoverStyle(theme),
  }), [plotText, theme]);

  // layout3D is memoized with NO dependencies to ensure perfect stability.
  // By keeping this object reference the same for the entire life of the mount,
  // we let Plotly's uirevision own the camera state without any "fights" from React.
  // The camera is set ONCE from localStorage at mount; subsequent state saves 
  // do not trigger a layout prop update, eliminating the "rubber-band" jump.
  const layout3D = React.useMemo(() => ({
    autosize: true,
    uirevision: 'umap-3d',
    margin: { l: 0, r: 0, b: 0, t: 0 },
    paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
    scene: {
      camera: initialCamera3D.current,
      // Hidden axes: no titles, ticks or hover spike lines, which would
      // otherwise appear as stray letters and lines across the empty scene.
      xaxis: { ...hiddenSceneAxis },
      yaxis: { ...hiddenSceneAxis },
      zaxis: { ...hiddenSceneAxis },
      bgcolor: 'transparent'
    },
    hovermode: 'closest',
    showlegend: false
  }), []); // intentionally empty deps — layout must be perfectly stable

  const plotConfig = React.useMemo(() => ({ displayModeBar: true, displaylogo: false, responsive: true }), []);

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <Layers size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
        </div>
      </div>
    );
  }

  if (!pipelineState?.pca && !pipelineState?.umap && (liveUnavailable || liveReopening || uploadedOnly)) {
    return <LiveUnavailable reopening={liveReopening} uploadedOnly={uploadedOnly} onOpenTab={setActiveTab} />;
  }

  if (!pipelineState?.pca && !pipelineState?.umap) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <AlertTriangle size={48} className="mx-auto text-amber-500 mb-4" />
          <h2 className="text-xl font-bold text-text mb-2">Run PCA first</h2>
          <p className="text-textMuted">The UMAP map is built from the PCA components.</p>
          {setActiveTab && <button type="button" className="btn btn-secondary mt-4" onClick={() => setActiveTab('pca')}>Go to PCA</button>}
        </div>
      </div>
    );
  }

  return (
    <div className="page-scroll umap-view flex flex-col custom-scrollbar">
      <PageHeader title="UMAP" titleAction={<DetailsPopover summaryClassName="inline-flex list-none cursor-pointer rounded p-2 text-textMuted hover:text-primary" label={<><Info size={16} aria-hidden="true" /><span className="sr-only">How to read UMAP</span></>}>
        Nearby cells have similar gene activity. Distances between far-apart groups are less meaningful.
      </DetailsPopover>} className="mb-3" actions={<>
          {!is2D && result && <CameraDownload graphRef={graphRef} groups={activeLegend} highlight={highlight} pointsOnly={pointsOnly} />}
          {nComponents === 2 && displayedResult && !settingsChanged && activeTraces.length > 0 && <button
              className="text-blue-500 dark:text-blue-400 border border-blue-500/50 hover:bg-blue-500/10 px-3 py-2 rounded text-sm flex items-center gap-2 transition"
              onClick={() => setSavePanelOpen(true)}
            ><ImageDown size={15} /> Save figure</button>}
          {displayedResult?.provenance?.id && (
            <button
              className="text-blue-500 dark:text-blue-400 border border-blue-500/50 hover:bg-blue-500/10 px-3 py-2 rounded text-sm flex items-center gap-2 transition"
              title="View recorded analysis" onClick={() => openProvenance(displayedResult.provenance.id)}
            ><FileText size={15} /><span className="sr-only sm:not-sr-only">View recorded analysis</span></button>
          )}
          {!showEmptyCompute && <button
            onClick={() => runUMAP()}
            disabled={running || restored.loading || !pipelineState?.pca || Boolean(umapValidationError)}
            className={`btn ${result && resultNComponents === nComponents
                ? 'btn-secondary border-primary text-primary'
                : 'btn-primary'
              } flex items-center gap-2`}
          >
            {running && <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4"></span>}
            {result && resultNComponents === nComponents
              ? 'Run again'
              : `Run ${nComponents}D UMAP`}
          </button>}
          <NextStepButton step="umap" done={Boolean(pipelineState?.umap) && !running} setActiveTab={setActiveTab} />
        </>} />

      {deploymentPolicy?.demoMode && isPbmcTutorial && (
        <p role="note" className="text-sm text-textMuted mb-4">
          Public 10x PBMC3k tutorial: measured gene expression, processed with Seurat QC, PCA, graph clustering and UMAP.
          Numeric clusters are computed groups, not validated cell-type annotations. This is one sample, without treatment replicates.{' '}
          <a href="https://satijalab.org/seurat/articles/pbmc3k_tutorial" target="_blank" rel="noreferrer">Source and workflow</a>
        </p>
      )}
      {deploymentPolicy?.demoMode && !isPbmcTutorial && (
        <p role="note" className="text-sm text-textMuted mb-4">
          Synthetic tutorial: 800 simulated cells and 200 features with deliberately strong group signals.
          Seurat calculates the embedding; the input is not measured patient data and these results are not biological evidence.
        </p>
      )}
      {restored.error && <div role="alert" className="card p-4 mb-4 text-left text-sm text-danger">
        {restored.error}{' '}<button type="button" onClick={restored.retry} className="inline underline">Try again</button>
      </div>}
      {error && (
        <div className="card p-4 mb-4 bg-danger/10 border-danger text-danger flex items-center gap-3">
          <AlertTriangle size={18} />
          <span className="text-sm font-medium">{error}</span>
        </div>
      )}

      <div className="shrink-0 mb-3 flex flex-wrap items-center gap-2 sm:gap-4">
          <div role="group" aria-label="Dimensions" className="w-32 sm:w-40">
            <div className="flex bg-black/5 dark:bg-slate-800 rounded-lg p-0.5 border border-border">
              <button
                aria-pressed={nComponents === 2}
                onClick={() => setParam('nComponents', 2)}
                className={`flex-1 py-2 rounded-md text-xs font-bold transition-all ${nComponents === 2 ? 'bg-primary text-white shadow' : 'text-textMuted'}`}
              >2D</button>
              <button
                aria-pressed={nComponents === 3}
                onClick={() => setParam('nComponents', 3)}
                disabled={!canUse3D}
                aria-describedby={!canUse3D ? 'umap-3d-unavailable' : undefined}
                title={!canUse3D ? '3D view is not available on this computer\'s graphics.' : undefined}
                className={`flex-1 py-2 rounded-md text-xs font-bold transition-all ${nComponents === 3 ? 'bg-primary text-white shadow' : 'text-textMuted'} ${!canUse3D ? 'cursor-not-allowed opacity-50' : ''}`}
              >3D</button>
            </div>
            {!canUse3D && (
              <p id="umap-3d-unavailable" role="status" className="text-xs text-textMuted mt-1.5">
                3D view is not available on this computer's graphics; the 2D view works.
              </p>
            )}
          </div>
          <button type="button" className="btn btn-secondary flex items-center gap-2" aria-expanded={showSettings}
            aria-controls="umap-settings" onClick={() => setSettingsOpen(!showSettings)}>
            <SlidersHorizontal size={16} aria-hidden="true" /><span className="sr-only sm:not-sr-only">UMAP settings</span>
          </button>
          {displayedResult?.result?.restored && <span className="text-xs text-textMuted" title="Showing the saved UMAP">Saved</span>}
          <div id="umap-settings" hidden={!showSettings} className={`${showSettings ? 'grid' : 'hidden'} card w-full grid-cols-1 gap-2 p-3 sm:gap-4 sm:p-4 sm:grid-cols-3`}>
            {displayedResult?.result?.restored && <p className="col-span-full text-sm text-textMuted">
              <strong>Settings used</strong>{' · '}
              {Object.keys(displayedResult.result.settings || {}).length
                ? <>{displayedResult.result.settings.dims != null && `PCA components: ${displayedResult.result.settings.dims}. `}{displayedResult.result.settings.n_neighbors != null && `Neighbours: ${displayedResult.result.settings.n_neighbors}. `}{displayedResult.result.settings.min_dist != null && `Minimum distance: ${displayedResult.result.settings.min_dist}. `}{displayedResult.result.settings.seed != null && `Random seed: ${displayedResult.result.settings.seed}.`}</>
                : "The settings were not recorded."}
            </p>}
            <h3 className="col-span-full text-sm font-medium">Next run</h3>
            <div className="grid grid-cols-[1fr_5rem] items-center gap-2 sm:block">
              <label htmlFor="umap-neighbors" className="block text-xs text-textMuted mb-1.5 font-medium">Neighbours per cell</label>
              <input
                id="umap-neighbors"
                type="number" value={nNeighborsInput} min={2} max={100} step={1}
                aria-invalid={!nNeighborsValid}
                onChange={e => setNNeighborsInput(e.target.value)}
                className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-blue-500"
              />
              <p className="hidden sm:block text-xs text-textMuted mt-1">Higher keeps more of the overall layout; lower shows more local detail.</p>
            </div>
            <div className="grid grid-cols-[1fr_5rem] items-center gap-2 sm:block">
              <label htmlFor="umap-dist" className="block text-xs text-textMuted mb-1.5 font-medium">Minimum distance</label>
              <input
                id="umap-dist"
                type="number" value={minDistInput} min={0} max={1.0} step={0.05}
                aria-invalid={!minDistValid}
                onChange={e => setMinDistInput(e.target.value)}
                className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-blue-500"
              />
              <p className="hidden sm:block text-xs text-textMuted mt-1">How tightly similar cells are packed together.</p>
            </div>
            <div className="grid grid-cols-[1fr_5rem] items-center gap-2 sm:block">
              <label htmlFor="umap-dims" className="block text-xs text-textMuted mb-1.5 font-medium">PCA components used</label>
              <input
                id="umap-dims"
                type="number" value={dimsInput} min={1} max={100} step={1}
                aria-invalid={!dimsValid}
                onChange={e => setDimsInput(e.target.value)}
                className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-blue-500"
              />
              <p className="hidden sm:block text-xs text-textMuted mt-1">Usually the same number used for clustering.</p>
            </div>
          </div>
        {umapValidationError && <p role="alert" className="mt-4 text-sm text-danger">{umapValidationError}</p>}
      </div>

      <div className="mb-2 empty:hidden flex flex-wrap items-center gap-2 text-sm text-textMuted">
        {restored.loading && <p role="status">Loading the saved UMAP…</p>}
        {!pipelineState?.pca && <p role="status">
          You can look at the saved UMAP. To make a new one, run PCA first.
        </p>}
        {displayedResult?.projectedFrom3D && <p role="note">Showing the first two coordinates of the saved 3D embedding.</p>}
        {displayedResult?.result?.sampled && <p role="note">
          Preview shows {displayedResult.result.n_points?.toLocaleString()} of {displayedResult.result.n_cells?.toLocaleString()} cells.
          {displayedResult.result.clusters_truncated && ' Some cell groups are omitted by the preview limit.'}
        </p>}
        {settingsChanged && (
          <p role="status">
            Showing a previous calculation. Settings or analysis state have changed; re-compute UMAP to apply them.
          </p>
        )}
      </div>

      {/* Plot area */}
      <div className="flex-1 flex flex-col xl:flex-row gap-4 min-h-[320px] max-xl:flex-none">
        <div className="flex-1 min-w-0 min-h-[320px] max-xl:min-h-[clamp(320px,80vw,520px)] bg-surface border border-border rounded-lg relative overflow-hidden flex items-center justify-center">
          {!result && !running && !restored.loading && (
            // Above the hidden plot layers: Plotly re-enables pointer events on
            // its own children, so an invisible plot would swallow clicks here.
            <div className="relative z-20 text-center p-8">
              <Layers size={48} className="mx-auto mb-4 text-slate-600" />
              <p className="text-textMuted">{restored.missing
                ? 'No UMAP reduction is present in this analysis. Adjust the settings above if needed, then compute one.'
                : `No ${nComponents}D UMAP has been computed for this analysis yet.`}</p>
              {showEmptyCompute && (
                <button type="button" onClick={() => runUMAP()} disabled={Boolean(umapValidationError)}
                  className="btn btn-primary mt-4">Run {nComponents}D UMAP</button>
              )}
            </div>
          )}

          {running && (
            <div className="absolute inset-0 z-20 grid place-content-center bg-surface text-center p-8">
              <div className="flex gap-2 justify-center mb-4">
                <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '0ms' }}></div>
                <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '150ms' }}></div>
                <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '300ms' }}></div>
              </div>
              <p className="text-textMuted animate-pulse">Making the {nComponents}D map…</p>
            </div>
          )}

          {/* Parallel Mounting strictly protects 3D Camera Angles and avoids graph-lines visual glitches */}
          {isHighPerfMode && nComponents === 2 ? (
            <div className={`w-full h-full absolute inset-0 z-10 flex items-center justify-center bg-slate-900/50 ${result ? 'opacity-100' : 'opacity-0'}`}>
              {loadingBase64 ? (
                <div className="flex flex-col items-center">
                  <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin mb-4"></div>
                  <p className="text-textMuted font-medium text-xs">Rendering High-Res PNG...</p>
                </div>
              ) : base64Image ? (
                <>
                  <img src={base64Image} alt={`UMAP embedding scatter plot (${nComponents}D), cells colored by ${colorBy || 'cluster'}`} className="max-w-full max-h-full object-contain p-2" />
                  <div className="absolute top-4 right-4 bg-primary/20 text-primary border border-primary/40 px-3 py-1 rounded-full text-xs font-semibold">
                    High-Performance View
                  </div>
                </>
              ) : null}
            </div>
          ) : (
            <>
              {cachedDims[2] && <div aria-hidden={!is2D} className={`w-full h-full absolute inset-0 ${is2D && result ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'}`}>
                <Plot
                  onClick={pickGroup}
                  data={traces2D}
                  layout={layout2D}
                  useResizeHandler
                  className="w-full h-full"
                  config={plotConfig}
                />
              </div>}
              {canUse3D && cachedDims[3] && (
                <div aria-hidden={is2D} className={`w-full h-full absolute inset-0 ${!is2D && result ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'}`}>
                  <Map3D
                    visible={!is2D && !!result}
                    graphRef={graphRef}
                    onClick={pickGroup}
                    data={traces3D}
                    layout={layout3D}
                    useResizeHandler
                    className="w-full h-full"
                    config={plotConfig}
                    boundedSceneZoom
                    onRelayout={(e) => {
                      let updated = false;
                      let newCamera = cameraRef.current ? { ...cameraRef.current } : {};

                      // Merge partial camera fragments that Plotly emits during drag
                      if (e['scene.camera']) { newCamera = { ...e['scene.camera'] }; updated = true; }
                      if (e['scene.camera.eye']) { newCamera = { ...newCamera, eye: e['scene.camera.eye'] }; updated = true; }
                      if (e['scene.camera.center']) { newCamera = { ...newCamera, center: e['scene.camera.center'] }; updated = true; }
                      if (e['scene.camera.up']) { newCamera = { ...newCamera, up: e['scene.camera.up'] }; updated = true; }

                      if (updated) {
                        // Update the ref only — no React state update, no re-render, no jitter.
                        // Plotly owns the live camera; we only persist it to localStorage.
                        cameraRef.current = newCamera;
                        if (debounceRef.current) clearTimeout(debounceRef.current);
                        debounceRef.current = setTimeout(() => {
                          // Only save if we have a reasonably complete camera object
                          if (cameraRef.current?.eye) {
                            setParam2('camera3D', cameraRef.current);
                          }
                        }, 1000); // 1000ms provides a safer buffer to avoid saving mid-interaction
                      }
                    }}
                  />
                </div>
              )}
            </>
          )}
        </div>

        {/* Cluster legend sidebar */}
        {result && (
          <div className="w-full xl:w-56 flex flex-col min-h-0 max-xl:max-h-96 flex-shrink-0">
            <div className="card p-3 min-h-0 flex-1 flex flex-col">
              <h4 className="font-semibold border-b border-border pb-2 mb-3 text-text text-sm">
                Cell groups <span className="text-textMuted font-normal">({activeLegend.length})</span>
              </h4>
              {(colorOptions.length > 0 || colorBy) && (
                <label className="mb-3 block text-xs font-medium text-textMuted">Colour by
                  <select className="input mt-1 w-full text-sm" value={colorBy} onChange={event => setColorBy(event.target.value)}>
                    <option value="">Current labels</option>
                    {colorOptions.map(column => <option key={column} value={column}>{friendlyColumnName(column) || column}</option>)}
                  </select>
                </label>
              )}
              {result.result.sampled && <p className="mb-2 text-xs text-textMuted">{pointsOnly ? 'Counts reflect displayed points only.' : 'Sampled map · counts include all cells.'}</p>}
              {activeLegend[highlight] && <GroupInspector group={activeLegend[highlight]} total={total} pointsOnly={pointsOnly}
                onClear={() => setHighlight(null)} navigate={setActiveTab} />}
              <div role="region" aria-label="Cell group counts" tabIndex={0} className="space-y-1 min-h-16 overflow-y-auto flex-1 [scrollbar-gutter:stable] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                {activeLegend.map((group, i) => (
                  <button
                    key={i}
                    type="button"
                    aria-pressed={highlight === i}
                    title={highlight === i ? 'Show all groups' : `Highlight ${group.name}`}
                    onClick={() => setHighlight(current => (current === i ? null : i))}
                    className={`flex w-full items-center gap-2 text-left text-xs p-1.5 rounded transition-colors hover:bg-primary/10 ${highlight === i ? 'bg-primary/10 ring-1 ring-primary' : ''} ${highlight !== null && highlight !== i ? 'opacity-50' : ''}`}
                  >
                    <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: group.color }}></span>
                    <span className="min-w-0 break-words text-text">{group.name}</span>
                    <span className="ml-auto text-textMuted font-mono">{group.count}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      <FigureSavePanel
        isOpen={savePanelOpen}
        onClose={() => setSavePanelOpen(false)}
        plotType="UMAP"
        baseParams={{ features: [], groupBy: 'seurat_clusters' }}
        userEmail={userEmail || ''}
        objectId={objectId || ''}
        deploymentPolicy={deploymentPolicy}
      />
    </div>
  );
}
