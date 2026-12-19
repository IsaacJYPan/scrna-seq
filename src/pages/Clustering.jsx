import './analysisUi.css';
import PageHeader from '../components/PageHeader';
import NextStepButton from '../components/NextStepButton';
import React from 'react';
import { Network, AlertTriangle, FileText, ChevronRight } from 'lucide-react';
import LiveUnavailable from '../components/LiveUnavailable';
import ResolutionSweep from '../components/ResolutionSweep';
import Plot, { getPlotHoverStyle } from '../components/Plot';
import { useTabParams } from '../hooks/useTabParams';
import { effectivePcaDims } from '../pipelines/pcaDims';
import { usePipelineStep } from '../hooks/usePipelineStep';
import { isTransientComputeBusy } from '../publicError';

export default function Clustering({ callApi, datasetInfo, currentProvId: _currentProvId, pcaProvId, openProvenance, pipelineState, rSessionId, sessionReady, userEmail, objectId, activeProjectSeed, theme, liveUnavailable, liveReopening, uploadedOnly, setActiveTab }) {
  const isPbmcTutorial = datasetInfo?.source === 'pbmc3k_demo' || datasetInfo?.metadata?.sourceType === 'pbmc3k_demo';
  const clusterSeed = activeProjectSeed || (isPbmcTutorial ? '0' : '');
  // Persisted parameters
  const [params, setParam] = useTabParams('cluster', userEmail, objectId, {
    algorithm: 1,
    resolution: isPbmcTutorial ? 0.5 : 0.8,
    // Empty: use the components chosen on the PCA page.
    dimsOverride: '',
    kParam: 20,
    nStart: 10
  });
  const { algorithm, resolution, dimsOverride, kParam, nStart } = params;
  const [pcaParams] = useTabParams('pca', userEmail, objectId, { npcs: 50, dims: '' });
  const pcaDims = effectivePcaDims({ pcaDims: pcaParams.dims, fallback: isPbmcTutorial ? 10 : 15 });
  const dims = dimsOverride === '' || dimsOverride == null ? pcaDims : dimsOverride;
  const [showComparison, setShowComparison] = React.useState(false);
  const [dimsText, setDimsText] = React.useState(String(dims));
  React.useEffect(() => setDimsText(String(dims)), [dims]);
  const integerWithin = (value, min, max) => value !== '' && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
  const parameterError = !integerWithin(dimsText, 5, 50) ? 'Principal components used must be a whole number from 5 to 50.'
    : !integerWithin(kParam, 5, 100) ? 'Neighbors per cell (Advanced options) must be a whole number from 5 to 100.'
    : !integerWithin(nStart, 1, 100) ? 'Number of starts (Advanced options) must be a whole number from 1 to 100.' : null;

  const { running, result, error, runStep: runClustering } = usePipelineStep({
    callApi,
    endpoint: `/cluster?dims=${dims}&resolution=${resolution}&algorithm=${algorithm}&seed=${clusterSeed}&k_param=${kParam}&n_start=${nStart}`,
    ipcContext: {
      operation: 'cluster',
      step: 'cluster',
      parentIds: pcaProvId ? [pcaProvId] : [],
      useCache: true,
      cacheParams: { type: 'cluster', dims, resolution, algorithm, seed: clusterSeed || 'random', kParam, nStart }
    },
    readyToHydrate: !!(datasetInfo && pipelineState?.pca),
    sessionReady,
    rSessionId
  });

  // A completed clustering is part of the analysis even when this page has no
  // cached run of its own. Read its groups (read-only) so the page shows the
  // result the sidebar marks as done instead of an empty area.
  const hasSavedClusters = Boolean(datasetInfo && pipelineState?.cluster && sessionReady);
  const [saved, setSaved] = React.useState({ status: 'idle', values: [], error: null });
  const [savedReload, setSavedReload] = React.useState(0);
  React.useEffect(() => {
    if (!hasSavedClusters || result) return undefined;
    let active = true;
    setSaved(current => ({ ...current, status: 'loading', error: null }));
    (async () => {
      let data;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        data = await callApi('/meta-values?column=seurat_clusters', {}, { useCache: false });
        if (!isTransientComputeBusy(data?.error) || attempt === 3) break;
        await new Promise(resolve => window.setTimeout(resolve, 400 * (attempt + 1)));
      }
      if (!active) return;
      if (data?.error || !Array.isArray(data?.values)) {
        setSaved({ status: 'error', values: [], error: 'The saved clusters could not be read.' });
        return;
      }
      const values = data.values
        .filter(row => row && row.value !== undefined && row.value !== null)
        .map(row => ({ value: String(row.value), count: Number(row.count) || 0 }))
        .sort((a, b) => (Number(a.value) - Number(b.value)) || a.value.localeCompare(b.value));
      setSaved({ status: 'ready', values, error: null });
    })().catch(() => { if (active) setSaved({ status: 'error', values: [], error: 'The saved clusters could not be read.' }); });
    return () => { active = false; };
  }, [hasSavedClusters, result, callApi, rSessionId, pipelineState?.clusterCount, savedReload]);

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <Network size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
        </div>
      </div>
    );
  }

  if (!pipelineState?.pca && (liveUnavailable || liveReopening || uploadedOnly)) {
    return <LiveUnavailable reopening={liveReopening} uploadedOnly={uploadedOnly} onOpenTab={setActiveTab} />;
  }

  if (!pipelineState?.pca) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <AlertTriangle size={48} className="mx-auto text-amber-500 mb-4" />
          <h2 className="text-xl font-bold text-text mb-2">Run PCA first</h2>
          <p className="text-textMuted">Clustering groups cells by their PCA components.</p>
          {setActiveTab && <button type="button" className="btn btn-secondary mt-4" onClick={() => setActiveTab('pca')}>Go to PCA</button>}
        </div>
      </div>
    );
  }

  const clusterNames = Array.isArray(result?.result?.cluster_names) ? result.result.cluster_names : 
                      (result?.result?.cluster_names ? [result.result.cluster_names] : []);
  const clusterSizes = Array.isArray(result?.result?.cluster_sizes) ? result.result.cluster_sizes : 
                      (result?.result?.cluster_sizes ? [result.result.cluster_sizes] : []);
  const algoName = algorithm === 4 ? 'Leiden' : 'Louvain';

  const barTrace = (names, sizes) => [{
    type: 'bar',
    x: names,
    y: sizes,
    marker: {
      color: sizes.map((_, i) => {
        const colors = ['#6366f1', '#8b5cf6', '#a855f7', '#d946ef', '#ec4899', '#f43f5e', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6'];
        return colors[i % colors.length];
      })
    },
    hovertemplate: '<b>Cluster %{x}</b><br>Cells: %{y:,}<extra></extra>',
    hoverlabel: getPlotHoverStyle(theme),
  }];
  const barData = barTrace(clusterNames, clusterSizes);

  const isDark = theme === 'dark';
  const plotText = isDark ? '#94a3b8' : '#475569';
  const plotGrid = isDark ? '#334155' : '#d8e0ea';
  const barLayout = {
    autosize: true,
    margin: { l: 50, r: 20, t: 10, b: 60 },
    paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
    font: { color: plotText, size: 12 },
    xaxis: { title: { text: 'Cluster' }, type: 'category', automargin: true, showgrid: false, zeroline: false },
    yaxis: { title: { text: 'Cells' }, automargin: true, gridcolor: plotGrid, zeroline: false },
    showlegend: false
  };

  return (
    <div className="page-scroll custom-scrollbar">
      <PageHeader title="Cluster" description="Compare resolutions before assigning cell types to clusters." className="mb-6" actions={<>
          {result && (
            <button
              className="text-primary border border-primary/50 hover:bg-primary/10 px-3 py-2 rounded text-sm flex items-center gap-2 transition"
              onClick={() => openProvenance(result.provenance.id)}
            ><FileText size={15} /> View recorded analysis</button>
          )}
          <button type="button" className="btn btn-secondary" disabled={running}
            aria-expanded={showComparison} aria-controls="resolution-comparison"
            onClick={() => setShowComparison(open => !open)}>
            {showComparison ? 'Hide comparison' : 'Compare resolutions'}
          </button>
          <button
            onClick={() => runClustering()}
            disabled={running || Boolean(parameterError)}
            className={`btn ${result || hasSavedClusters ? 'btn-secondary border-primary text-primary' : 'btn-primary'} flex items-center gap-2`}
          >
            {running && <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4"></span>}
            {result || hasSavedClusters ? 'Run again' : 'Run clustering'}
          </button>
          <NextStepButton step="cluster" done={Boolean(result || hasSavedClusters) && !running} setActiveTab={setActiveTab} />
        </>} />

      {error && (
        <div className="card p-4 mb-6 bg-danger/10 border-danger text-danger flex items-center gap-3">
          <AlertTriangle size={18} />
          <span className="text-sm font-medium">{error}</span>
        </div>
      )}

      {parameterError && <p role="alert" className="text-sm text-danger mb-4">{parameterError}</p>}

      {/* Parameters — always visible so user can re-cluster */}
      <div className="analysis-parameter-card card p-4 sm:p-6 mb-8 border-l-4 border-l-primary">
        <h3 className="font-bold flex items-center gap-2 text-text mb-5">
          Settings
        </h3>
        <div className="analysis-parameter-grid">
          <div>
            <label htmlFor="cluster-res" className="block text-xs text-textMuted mb-1.5 font-medium">Resolution</label>
            <div className="analysis-resolution-row">
              <input
                id="cluster-res"
                type="range" min="0.1" max="2.0" step="0.05" value={resolution}
                onChange={e => setParam('resolution', parseFloat(e.target.value))}
                className="flex-1 accent-primary"
              />
              <output htmlFor="cluster-res" className="text-sm font-mono text-text font-bold">{resolution}</output>
            </div>
            <p className="text-xs text-textMuted mt-1">Higher values usually produce more clusters.</p>
          </div>
          <div>
            <label htmlFor="cluster-dims" className="block text-xs text-textMuted mb-1.5 font-medium">Principal components used</label>
            <input
              id="cluster-dims"
              type="number" value={dimsText} min={5} max={50}
              onChange={e => {
                setDimsText(e.target.value);
                if (integerWithin(e.target.value, 5, 50)) {
                  const next = Number(e.target.value);
                  setParam('dimsOverride', next === pcaDims ? '' : next);
                }
              }}
              className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary"
            />
            <p className="text-xs text-textMuted mt-1">
              {dimsOverride === '' || dimsOverride == null
                ? 'The number chosen on the PCA page.'
                : <>Changed from the PCA page&apos;s {pcaDims}. <button type="button" className="underline" onClick={() => setParam('dimsOverride', '')}>Use {pcaDims}</button></>}
            </p>
          </div>
          <div>
            <label htmlFor="cluster-algo" className="block text-xs text-textMuted mb-1.5 font-medium">Method</label>
            <select
              id="cluster-algo"
              value={algorithm}
              onChange={e => setParam('algorithm', parseInt(e.target.value))}
              className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary"
            >
              <option value={4}>Leiden</option>
              <option value={1}>Louvain</option>
            </select>
          </div>
        </div>

        <details className="mt-6 border-t border-border/50 pt-4 group">
          <summary className="text-sm font-bold flex items-center gap-2 cursor-pointer text-textMuted hover:text-text transition-colors list-none">
            <ChevronRight size={14} className="text-primary group-open:rotate-90 transition-transform" /> Advanced options
          </summary>
          <div className="mt-4 p-4 bg-black/10 rounded-lg border border-border/50 analysis-advanced-grid">
            <div>
              <label htmlFor="cluster-k" className="block text-xs text-textMuted mb-1.5 font-medium">Neighbors per cell</label>
              <input
                id="cluster-k"
                type="number" value={kParam} min={5} max={100}
                onChange={e => setParam('kParam', e.target.value === '' ? '' : Number(e.target.value))}
                className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary"
              />
              <p className="text-xs text-textMuted mt-1">How many similar cells each cell links to (default 20)</p>
            </div>
            <div>
              <label htmlFor="cluster-nstart" className="block text-xs text-textMuted mb-1.5 font-medium">Number of starts</label>
              <input
                id="cluster-nstart"
                type="number" value={nStart} min={1} max={100}
                onChange={e => setParam('nStart', e.target.value === '' ? '' : Number(e.target.value))}
                className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary"
              />
              <p className="text-xs text-textMuted mt-1">Repeats of the clustering, keeping the best (default 10)</p>
            </div>
          </div>
        </details>
      </div>

      {showComparison && !running && (
        <div id="resolution-comparison" className="mb-6">
          <ResolutionSweep
            key={[dims, kParam, algorithm, nStart].join(':')}
            disabled={Boolean(parameterError)}
            callApi={callApi}
            dims={dims}
            kParam={kParam}
            algorithm={algorithm}
            nStart={nStart}
            onUseResolution={(value) => {
              setParam('resolution', value);
              setShowComparison(false);
              document.getElementById('cluster-res')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }}
          />
        </div>
      )}
      {running && (
        <div className="flex flex-col items-center justify-center h-48 space-y-4">
          <div className="flex gap-2">
            <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '0ms' }}></div>
            <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '150ms' }}></div>
            <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '300ms' }}></div>
          </div>
          <p className="text-textMuted font-medium animate-pulse">Clustering at resolution {resolution} ({algoName})…</p>
        </div>
      )}

      {!result && !running && hasSavedClusters && (
        <section aria-label="Saved clustering" className="space-y-6">
          {saved.status === 'loading' && <p role="status" className="text-sm text-textMuted">Loading the saved clustering…</p>}
          {saved.status === 'error' && <p role="alert" className="text-sm text-danger">
            {saved.error} <button type="button" className="underline" onClick={() => setSavedReload(count => count + 1)}>Try again</button>
          </p>}
          {saved.status === 'ready' && saved.values.length > 0 && <>
            <p role="note" className="text-sm text-textMuted">Saved clusters</p>
            <div className="analysis-metrics">
              <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
                <div className="text-xs text-textMuted font-medium mb-1">Clusters</div>
                <div className="text-2xl font-semibold text-primary">{saved.values.length}</div>
              </div>
              <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
                <div className="text-xs text-textMuted font-medium mb-1">Cells</div>
                <div className="text-2xl font-semibold text-text">{saved.values.reduce((total, row) => total + row.count, 0).toLocaleString()}</div>
              </div>
              <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
                <div className="text-xs text-textMuted font-medium mb-1">Largest cluster</div>
                <div className="text-2xl font-semibold text-text">{Math.max(...saved.values.map(row => row.count)).toLocaleString()}</div>
              </div>
              <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
                <div className="text-xs text-textMuted font-medium mb-1">Smallest cluster</div>
                <div className="text-2xl font-semibold text-text">{Math.min(...saved.values.map(row => row.count)).toLocaleString()}</div>
              </div>
            </div>
            <div className="card p-6">
              <h3 className="font-semibold text-text mb-4">Cells per cluster</h3>
              <div className="h-[300px]">
                <Plot
                  data={barTrace(saved.values.map(row => row.value), saved.values.map(row => row.count))}
                  layout={barLayout}
                  config={{ displayModeBar: false, responsive: true }}
                  className="w-full h-full"
                  useResizeHandler
                />
              </div>
            </div>
          </>}
        </section>
      )}

      {result && (
        <div className="space-y-6">
          {/* Summary */}
          <div className="analysis-metrics">
            <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
              <div className="text-xs text-textMuted font-medium mb-1">Clusters</div>
              <div className="text-2xl font-semibold text-primary">{result.result?.n_clusters}</div>
            </div>
            <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
              <div className="text-xs text-textMuted font-medium mb-1">Method</div>
              <div className="text-lg font-bold text-text">{result.result?.algorithm}</div>
            </div>
            <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
              <div className="text-xs text-textMuted font-medium mb-1">Resolution</div>
              <div className="text-2xl font-semibold text-text">{result.result?.resolution}</div>
            </div>
            <div className="card p-4 bg-black/5 dark:bg-black/20 text-center shadow-inner">
              <div className="text-xs text-textMuted font-medium mb-1">Components used</div>
              <div className="text-lg font-bold text-text">{result.result?.dims_used}</div>
            </div>
          </div>

          {/* Cluster size distribution */}
          <div className="card p-6">
            <h3 className="font-semibold text-text mb-4">Cells per cluster</h3>
            <div className="h-[300px]">
              <Plot
                data={barData}
                layout={barLayout}
                config={{ displayModeBar: false, responsive: true }}
                className="w-full h-full"
                useResizeHandler
              />
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
