import LiveUnavailable from '../components/LiveUnavailable';
import { DEFAULT_SEURAT_PIPELINE_PARAMS, qcLossWarning } from '../components/seuratPipelinePanelModel';
import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  Activity,
  SlidersHorizontal,
  AlertTriangle,
  Scissors,
  Check,
  FileText,
} from 'lucide-react';
import Plot, { getPlotHoverStyle } from '../components/Plot';

export function qcValues(value) {
  if (value == null) return [];
  return (Array.isArray(value) ? value : [value]).map(item => item == null ? NaN : Number(item));
}
import { useTabParams } from '../hooks/useTabParams';
import { usePipelineStep } from '../hooks/usePipelineStep';
import { publicErrorMessage } from '../publicError';
import PageHeader from '../components/PageHeader';
import NextStepButton from '../components/NextStepButton';

const QC_METRICS = {
  'percent.mt': { label: 'Mitochondrial RNA', format: '.2f', suffix: '%' },
  nFeature_RNA: { label: 'Genes detected', format: ',.0f' },
  nCount_RNA: { label: 'RNA counts', format: ',.0f' },
};

function qcMetricLabel(metric) {
  return QC_METRICS[metric]?.label || metric;
}

function qcMetricHover(metric, axis) {
  const { label, format, suffix = '' } = QC_METRICS[metric] || { label: metric, format: '.2f' };
  return `${label}: %{${axis}:${format}}${suffix}`;
}

const PLOT_TABS = [
  { id: 'mt', label: 'Mitochondrial RNA' },
  { id: 'features', label: 'Detected genes' },
  { id: 'counts', label: 'RNA counts' },
  { id: 'scatter', label: 'Compare two measures' },
  { id: 'stats', label: 'Summary table' },
];

function qcUnavailableMessage(rawError, { datasetInfo, sessionReady } = {}) {
  if (!datasetInfo) return 'Open a dataset from Projects first.';
  if (!sessionReady) {
    return 'A dataset is selected, but the private analysis workspace is not ready. Reload or open the saved version before running QC.';
  }

  const message = String(rawError || '').trim();
  if (/analysis object not found/i.test(message)) {
    return 'This dataset appears in Runs & Results, but it is not open in your private analysis workspace. Reload the demo analysis or open its saved version when that workflow is available.';
  }
  if (/no object loaded|load data first/i.test(message)) {
    return 'This dataset appears in Runs & Results, but it is not open in your private analysis workspace. Reload the demo analysis to continue interactive work.';
  }
  return publicErrorMessage(message, 'QC distribution data is unavailable for the selected analysis.');
}

// Cells kept in each sample at the last filter; a sample that kept much less
// than the others is flagged, since it can drive later comparisons.
export function QcKeptBySample({ rows, preview = false, sampled = false }) {
  const shares = rows.map(row => (row.before > 0 ? row.after / row.before : 0));
  const sorted = [...shares].sort((x, y) => x - y);
  const typical = sorted[Math.floor(sorted.length / 2)];
  return (
    <details className="mt-1 text-xs" open={(preview && rows.length <= 6) || shares.some(share => share < typical / 2)}>
      <summary className="cursor-pointer text-textMuted">
        {preview ? 'Proposed retention by sample' : 'Cells kept in each sample'}
        {sampled && ' · Preview cells only'}
      </summary>
      <table aria-label={preview ? 'Proposed retention by sample' : 'Last filter by sample'} className="mt-2 w-full max-w-xl">
        <thead><tr className="text-left text-textMuted">
          <th className="py-0.5 pr-3 font-medium">Sample</th>
          <th className="py-0.5 pr-3 text-right font-medium">Before</th>
          <th className="py-0.5 pr-3 text-right font-medium">{preview ? 'Would keep' : 'Kept'}</th>
          <th className="py-0.5 text-right font-medium">Retained</th>
        </tr></thead>
        <tbody>
          {rows.map((row, i) => {
            const low = shares[i] < typical / 2;
            return (
              <tr key={row.name} className={low ? 'text-danger' : 'text-text'}>
                <td className="py-0.5 pr-3">{row.name}{low && ' (much lower than the others)'}</td>
                <td className="py-0.5 pr-3 text-right font-mono">{Number(row.before).toLocaleString()}</td>
                <td className="py-0.5 pr-3 text-right font-mono">{Number(row.after).toLocaleString()}</td>
                <td className="py-0.5 text-right font-mono">{Math.round(shares[i] * 100)}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

export default function QualityControl({ callApi, datasetInfo, currentProvId, openProvenance, pipelineState, theme, rSessionId, userEmail, userId, objectId, sessionReady, currentWs, liveUnavailable, liveReopening, uploadedOnly, setActiveTab }) {
  const [activePlot, setActivePlot] = useState('mt');
  const projectId = datasetInfo?.projectId || currentWs?.selectedProjectId || null;
  const projectRole = currentWs?.projects?.find((project) => project.id === projectId)?.role;
  const ownsObject = !datasetInfo?.ownerUserId || Number(datasetInfo.ownerUserId) === Number(userId);
  const canMutate = ['owner', 'admin', 'analyst'].includes(projectRole) && ownsObject;



  // Real distribution data from the backend
  const [distributions, setDistributions] = useState(null);
  const [loadingDist, setLoadingDist] = useState(false);

  // Persisted threshold state. Start from the pipeline's own defaults, so the
  // QC page and the pipeline form agree; the live counts below show when a
  // tissue needs other cutoffs. The PBMC 3k tutorial keeps the tutorial's own
  // limits (200-2,500 genes, under 5% mitochondrial RNA), which suit that
  // older chemistry but remove most cells from current 10x data.
  const isPbmcTutorial = datasetInfo?.source === 'pbmc3k_demo' || datasetInfo?.metadata?.sourceType === 'pbmc3k_demo';
  const genericQcDefaults = isPbmcTutorial
    ? { mtCutoff: 5, minFeatures: 200, maxFeatures: 2500, minCounts: 0 }
    : {
      mtCutoff: DEFAULT_SEURAT_PIPELINE_PARAMS.maxPercentMt,
      minFeatures: DEFAULT_SEURAT_PIPELINE_PARAMS.minFeaturesFilter,
      maxFeatures: DEFAULT_SEURAT_PIPELINE_PARAMS.maxFeaturesFilter,
      minCounts: 0,
    };
  const [params, setParam, setParams] = useTabParams('qc', userEmail, objectId, genericQcDefaults);
  const { mtCutoff, minFeatures, maxFeatures, minCounts } = params;
  // A queued pipeline records the thresholds it filtered with. Start from those
  // rather than generic defaults, unless the person has already edited them.
  const recordedThresholds = pipelineState?.qcThresholds || null;
  const laterSteps = [['normalize', 'Normalize'], ['pca', 'PCA'], ['cluster', 'Cluster'], ['umap', 'UMAP'], ['integrate', 'Integration (if needed)'], ['annotate', 'Annotation']]
    .filter(([key]) => pipelineState?.[key]).map(([, label]) => label);
  const recordedKey = recordedThresholds ? `${objectId}:${JSON.stringify(recordedThresholds)}` : '';
  useEffect(() => {
    if (!recordedThresholds) return;
    setParams(prev => (Object.keys(genericQcDefaults).every(key => prev[key] === genericQcDefaults[key])
      ? { ...prev, ...recordedThresholds }
      : prev));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordedKey]);

  // Fetch real distributions when data is loaded
  const [showPoints, setShowPoints] = useState({ mt: true, features: true, counts: true });
  const [pointOpacity, setPointOpacity] = useState({ mt: 1.0, features: 1.0, counts: 1.0, scatter: 1.0 });
  const [zoomY, setZoomY] = useState(true);
  const [splitBySample, setSplitBySample] = useState(false);
  const [scatterX, setScatterX] = useState('nCount_RNA');
  const [scatterY, setScatterY] = useState('percent.mt');


  useEffect(() => {
    let active = true;
    const stop = () => { active = false; };

    if (!datasetInfo) {
      setDistributions(null);
      setLoadingDist(false);
      setError(null);
      return stop;
    }

    if (datasetInfo && !canMutate) {
      // Detailed distributions come from the owner's private live R object.
      // Project viewers may inspect persisted summary metrics only.
      setDistributions(null);
      setLoadingDist(false);
      setError(null);
      return stop;
    }
    if (datasetInfo && !sessionReady) {
      setDistributions(null);
      setLoadingDist(false);
      setError(qcUnavailableMessage(null, { datasetInfo, sessionReady }));
      return stop;
    }

    // Re-fetch for every object/session context. A previous request must not
    // block the new one or commit its data after the workspace has changed.
    setLoadingDist(true);
    setDistributions(null);
    Promise.resolve()
      .then(() => callApi('/qc-distributions', {}, { useCache: false }))
      .then(data => {
        if (!active) return;
        if (data.error) {
          setError(qcUnavailableMessage(data.error, { datasetInfo, sessionReady }));
        } else {
          setDistributions(data);
          setError(null); // clear any previous 'no object' error
        }
        setLoadingDist(false);
      })
      .catch(() => {
        if (!active) return;
        setError('Failed to fetch QC distributions.');
        setLoadingDist(false);
      });
    return stop;
  // Fetch scope follows the selected data and session, not callback identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetInfo, rSessionId, sessionReady, canMutate]);

  const mtCutoffNum = Number(mtCutoff);
  const minFeatNum = Number(minFeatures);
  const maxFeatNum = Number(maxFeatures);
  const minCountsNum = Number(minCounts);
  const validationError = !Number.isFinite(mtCutoffNum) || mtCutoffNum <= 0 || mtCutoffNum > 100
    ? 'Most mitochondrial RNA must be greater than 0 and no more than 100.'
    : String(minFeatures).trim() === '' || !Number.isInteger(minFeatNum) || minFeatNum < 0
      ? 'Fewest genes must be a whole number of 0 or more.'
      : !Number.isInteger(maxFeatNum) || maxFeatNum <= minFeatNum
        ? 'Most genes must be a whole number greater than Fewest genes.'
        : String(minCounts).trim() === '' || !Number.isInteger(minCountsNum) || minCountsNum < 0
          ? 'Fewest RNA counts must be a whole number of 0 or more.'
          : null;

  const endpoint = '/qc';
  const qcPayload = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mt_threshold: mtCutoffNum,
      min_features: minFeatNum,
      max_features: maxFeatNum,
      min_counts: minCountsNum
    })
  };

  const { running: filtering, result, error, setError, runStep: runFiltering } = usePipelineStep({
    callApi,
    endpoint,
    payload: qcPayload,
    ipcContext: {
      operation: 'quality-control',
      step: 'qc',
      parentIds: currentProvId ? [currentProvId] : [],
      useCache: false,
      cacheParams: { type: 'qc', mtCutoffNum, minFeatNum, maxFeatNum, minCountsNum }
    },
    autoHydrate: false, // QC is manually triggered
    sessionReady,
    rSessionId
  });
  const handleFiltering = () => {
    if (!canMutate) {
      setError(projectRole === 'viewer'
        ? 'This is a read-only project view. Your role can inspect recorded QC results but cannot change filtering.'
        : 'Create or open your private saved-analysis copy before changing QC filters.');
      return;
    }
    if (validationError) {
      setError(validationError);
      return;
    }
    runFiltering();
  };

  // --- Compute stats from real distribution data ---
  // A filter that keeps one cell can come back as a bare number, not a list.
  const mtValues = React.useMemo(() => qcValues(distributions?.percent_mt), [distributions]);
  const featureValues = React.useMemo(() => qcValues(distributions?.nFeature_RNA), [distributions]);
  const countValues = React.useMemo(() => qcValues(distributions?.nCount_RNA), [distributions]);

  const mtJitter = React.useMemo(() => mtValues.map(() => (Math.random() - 0.5) * 0.4), [mtValues]);
  const featureJitter = React.useMemo(() => featureValues.map(() => (Math.random() - 0.5) * 0.4), [featureValues]);
  const countJitter = React.useMemo(() => countValues.map(() => (Math.random() - 0.5) * 0.4), [countValues]);
  // A multi-sample object reports each value's sample; QC can then be read per sample.
  const sampleIds = React.useMemo(() => (
    distributions?.sample_id != null && [].concat(distributions.sample_id).length === mtValues.length ? [].concat(distributions.sample_id).map(String) : null
  ), [distributions, mtValues]);
  const sampleNames = React.useMemo(() => (sampleIds
    ? [...new Set(sampleIds)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : []), [sampleIds]);
  const split = splitBySample && sampleNames.length > 1;
  const sampleIndex = React.useMemo(() => new Map(sampleNames.map((name, i) => [name, i])), [sampleNames]);

  // Guard rendering AFTER all hooks so the hook call order stays stable across
  // renders (React rules-of-hooks). Returning before usePipelineStep / the useMemo
  // calls above would change the hook count when datasetInfo toggles (e.g. logout,
  // project switch, or clearing the selected object) and crash the page.
  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <Activity size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
          <p className="text-textMuted">Open a dataset from Projects first.</p>
        </div>
      </div>
    );
  }

  if (!pipelineState?.qc && (liveUnavailable || liveReopening || uploadedOnly)) return <LiveUnavailable reopening={liveReopening} uploadedOnly={uploadedOnly} onOpenTab={setActiveTab} />;

  const quantile = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const median = arr => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const mean = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

  const previewSize = mtValues.length;
  const completeRows = previewSize > 0 && [countValues, featureValues, mtValues].every(values =>
    values.length === previewSize && values.every(Number.isFinite));
  // The interactive /qc handler excludes equality at all four limits.
  const failsMt = value => value >= mtCutoffNum;
  const failsGenes = value => value <= minFeatNum || value >= maxFeatNum;
  const failsCounts = value => value <= minCountsNum;
  const proposed = sampleNames.map(name => ({ name, before: 0, after: 0 }));
  const passing = validationError || !completeRows ? null : mtValues.reduce((total, mt, i) => {
    const keep = Number(!failsMt(mt) && !failsGenes(featureValues[i]) && !failsCounts(countValues[i]));
    if (sampleIds) {
      const row = proposed[sampleIndex.get(sampleIds[i])];
      row.before += 1;
      row.after += keep;
    }
    return total + keep;
  }, 0);
  const sampled = distributions?.sampled || previewSize !== Number(distributions?.n_cells);
  const stats = distributions ? {
    mt: [
      { label: 'Median', value: median(mtValues).toFixed(2) + '%' },
      { label: 'Mean', value: mean(mtValues).toFixed(2) + '%' },
      { label: 'At or above limit', value: mtValues.filter(failsMt).length }
    ],
    features: [
      { label: 'Median', value: Math.round(median(featureValues)).toLocaleString() },
      { label: 'Mean', value: Math.round(mean(featureValues)).toLocaleString() },
      { label: 'Outside limits', value: featureValues.filter(failsGenes).length }
    ],
    counts: [
      { label: 'Median', value: Math.round(median(countValues)).toLocaleString() },
      { label: 'Mean', value: Math.round(mean(countValues)).toLocaleString() },
      { label: 'Low counts', value: countValues.filter(failsCounts).length }
    ],
    global: [
      { label: 'Total cells', value: distributions.n_cells?.toLocaleString() || '—' },
      { label: sampled ? 'Passing in preview' : 'Passing', value: passing?.toLocaleString() ?? '—' }
    ]
  } : null;

  const baseLayout = {
    autosize: true,
    paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
    font: { color: theme === 'light' ? '#475569' : '#94a3b8', size: 11, family: 'Inter, system-ui' },
    margin: { l: 60, r: 30, t: 20, b: 55 },
    showlegend: false,
    hoverlabel: getPlotHoverStyle(theme),
    hovermode: 'closest',
    hoverdistance: 30,
    spikedistance: 30,
    uirevision: `${activePlot}:${zoomY}:${split}` // Preserves user zoom across state changes, resets when zoom toggles.
  };

  // "Zoom" fits the axis to the bulk of cells (95th percentile) and the
  // cutoffs, so a long tail (mito up to 100%) does not flatten the violin.
  const yAxis = (title, values, cutoffs) => {
    if (!zoomY || values.length < 20) return { title: { text: title }, autorange: true, zeroline: false };
    const top = Math.max(quantile(values, 0.95), ...cutoffs.filter(Number.isFinite));
    const max = values.reduce((a, b) => (b > a ? b : a), -Infinity);
    return { title: { text: title }, range: [0, Math.min(max, top) * 1.08 || 1], zeroline: false };
  };

  const seuratViolin = (id, yvals, color, hover, jitteredX) => {
    const points = showPoints[id] ? [{
      type: 'scattergl',
      x: split ? jitteredX.map((j, i) => sampleIndex.get(sampleIds[i]) + j) : jitteredX,
      y: yvals,
      ...(split ? { text: sampleIds } : {}),
      mode: 'markers',
      marker: { size: 2, opacity: pointOpacity[id], color: theme === 'light' ? '#000000' : '#ffffff' },
      hovertemplate: split ? hover.replace('<extra>', '<br>%{text}<extra>') : hover,
      hoverlabel: getPlotHoverStyle(theme),
      showlegend: false
    }] : [];
    const violin = (values, position, name) => ({
      type: 'violin',
      x: Array(values.length).fill(position),
      y: values,
      name,
      points: false,
      spanmode: 'hard',
      fillcolor: color,
      line: { color: color, width: split ? 1 : 2 },
      box: { visible: false },
      meanline: { visible: false },
      hoverinfo: 'skip',
      showlegend: false
    });
    if (!split) return [violin(yvals, 0), ...points];
    return [
      ...sampleNames.map((name, k) => violin(yvals.filter((_, i) => sampleIds[i] === name), k, name)),
      ...points,
    ];
  };
  // One violin, or one per sample along the x-axis; cutoff lines span them all.
  const violinXAxis = split
    ? { range: [-0.6, sampleNames.length - 0.4], fixedrange: true, tickvals: sampleNames.map((_, i) => i), ticktext: sampleNames, tickangle: -45, automargin: true }
    : { range: [-0.6, 0.6], fixedrange: true, showticklabels: false };
  const cutoffLine = (y) => ({ type: 'line', x0: -0.5, x1: split ? sampleNames.length - 0.5 : 0.5, y0: y, y1: y, line: { color: '#f43f5e', dash: 'dash', width: 2 } });
  const perSample = (values, test) => sampleNames.map((name) => {
    const subset = values.filter((_, i) => sampleIds[i] === name);
    return { name, median: median(subset), outside: subset.filter(test).length, total: subset.length };
  });

  const getValues = (metric) => metric === 'nCount_RNA' ? countValues : (metric === 'nFeature_RNA' ? featureValues : mtValues);

  const plotConfigs = distributions ? {
    mt: {
      data: [...seuratViolin('mt', mtValues, '#22c55e', `<b>${qcMetricHover('percent.mt', 'y')}</b><extra></extra>`, mtJitter)],
      layout: {
        ...baseLayout,
        hovermode: 'closest',
        xaxis: violinXAxis,
        yaxis: yAxis('% MT', mtValues, [Number(mtCutoff)]),
        shapes: [cutoffLine(mtCutoff)]
      },
      title: 'Mitochondrial RNA per cell', color: '#22c55e', hint: 'A high share often means a damaged or dying cell. Cells on or above the red line are removed.'
    },
    features: {
      data: [...seuratViolin('features', featureValues, '#a855f7', `<b>${qcMetricHover('nFeature_RNA', 'y')}</b><extra></extra>`, featureJitter)],
      layout: {
        ...baseLayout,
        hovermode: 'closest',
        xaxis: violinXAxis,
        yaxis: yAxis('Genes detected per cell', featureValues, [Number(maxFeatures)]),
        shapes: [cutoffLine(minFeatures), cutoffLine(maxFeatures)]
      },
      title: 'Genes detected per cell', color: '#a855f7', hint: 'Very few genes can mean an empty droplet; very many can mean two cells captured together. Cells on or outside the red lines are removed.'
    },
    counts: {
      data: [...seuratViolin('counts', countValues, '#3b82f6', `<b>${qcMetricHover('nCount_RNA', 'y')}</b><extra></extra>`, countJitter)],
      layout: {
        ...baseLayout,
        hovermode: 'closest',
        xaxis: violinXAxis,
        yaxis: yAxis('RNA counts per cell', countValues, [Number(minCounts)]),
        shapes: [cutoffLine(minCounts)]
      },
      title: 'RNA counts per cell', color: '#3b82f6', hint: 'Cells with very few RNA molecules are likely empty droplets or debris. Cells on or below the red line are removed.'
    },
    scatter: {
      data: [{
        type: 'scattergl', mode: 'markers',
        x: getValues(scatterX), y: getValues(scatterY),
        marker: { size: 3, color: '#f43f5e', opacity: pointOpacity['scatter'] },
        hovertemplate: `${qcMetricHover(scatterX, 'x')}<br>${qcMetricHover(scatterY, 'y')}<extra></extra>`
      }],
      layout: {
        ...baseLayout,
        xaxis: { title: { text: qcMetricLabel(scatterX) + (scatterX === 'percent.mt' ? ' (%)' : '') } },
        yaxis: { title: { text: qcMetricLabel(scatterY) + (scatterY === 'percent.mt' ? ' (%)' : '') } },
      },
      title: 'Two measures side by side', color: '#f43f5e', hint: 'Each dot is a cell. Most cells form one main group; cells that sit apart from it are worth a look.'
    }
  } : {};

  const currentPlot = plotConfigs[activePlot];
  const sampleStats = split && distributions ? {
    mt: { unit: '%', digits: 2, rows: perSample(mtValues, failsMt), outsideLabel: 'at or above cutoff' },
    features: { unit: '', digits: 0, rows: perSample(featureValues, failsGenes), outsideLabel: 'outside bounds' },
    counts: { unit: '', digits: 0, rows: perSample(countValues, failsCounts), outsideLabel: 'low counts' },
  }[activePlot] : null;

  return (
    <div className="page-scroll custom-scrollbar">
      {/* Header */}
      <PageHeader title="Quality control" className="mb-3" actions={<>
          {passing != null && <span role="status" className="text-sm font-medium text-text">
            {sampled
              ? `${passing.toLocaleString()} of a ${previewSize.toLocaleString()}-cell preview pass (${(passing * 100 / previewSize).toFixed(1)}%)`
              : `${passing.toLocaleString()} of ${previewSize.toLocaleString()} cells pass (${(passing * 100 / previewSize).toFixed(1)}%)`}
          </span>}
          {result && (
            <button
              className="btn btn-secondary"
              onClick={() => openProvenance(result.provenance.id)}
            ><FileText size={15} /> View recorded analysis</button>
          )}
          <button
            onClick={handleFiltering}
            disabled={!canMutate || filtering || !distributions || Boolean(validationError)}
            className={`btn ${(result || pipelineState?.qc) ? 'btn-secondary' : 'btn-primary'} flex items-center justify-center gap-2`}
          >
            {filtering && <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4"></span>}
            {!filtering && (result || pipelineState?.qc) && <ShieldCheck size={18} />}
            {!filtering && !result && !pipelineState?.qc && <SlidersHorizontal size={18} />}
            {filtering ? 'Filtering…' : (result || pipelineState?.qc) ? 'Filter again' : 'Filter cells'}
          </button>
          <NextStepButton step="qc" done={Boolean(pipelineState?.qc) && !filtering} setActiveTab={setActiveTab} />
        </>} />

      {canMutate && laterSteps.length > 0 && (
        <p role="note" className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          Filtering again uses the original cells when available and clears {laterSteps.join(', ')}. Run those steps again afterwards.
        </p>
      )}

      {!canMutate && (
        <div role="note" className="card p-4 mb-6 border-primary/30 bg-primary/5 text-sm text-textMuted">
          {projectRole === 'viewer'
            ? 'Read-only project view: saved QC summary metrics remain available when recorded. Detailed distributions and plots stay private to the analysis owner.'
            : 'QC filtering is disabled until this analysis is opened as your private saved-analysis copy.'}
        </div>
      )}

      {error && (
        <div className="card p-4 mb-6 bg-danger/10 border-danger text-danger flex items-center gap-3">
          <AlertTriangle size={18} />
          <span className="text-sm font-medium">{error}</span>
        </div>
      )}

      {/* Summary Statistics Card */}
      {(result || pipelineState?.qcSummary || pipelineState?.qc) && (() => {
        const summary = result?.result || pipelineState?.qcSummary;
        const count = summary?.post_filter_cells ?? distributions?.current_cells ?? distributions?.n_cells;
        const removed = [
          ['high mitochondrial RNA', summary?.removed_mt],
          ['too few or too many genes', summary?.removed_features],
          ['too few RNA counts', summary?.removed_counts],
        ].filter(([, value]) => Number.isFinite(Number(value)) && Number(value) > 0);
        const removedTotal = Number(summary?.pre_filter_cells) - Number(summary?.post_filter_cells);
        const perSampleKept = Array.isArray(summary?.per_sample) ? summary.per_sample : [];
        const medianMt = summary?.median_mt;
        return (
          <div className={`card px-4 py-2 mb-3 border-t-4 ${result ? 'border-t-success' : 'border-t-primary/50'}`}>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <h3 className="text-sm font-semibold text-text">Filtering done</h3>
              <div className="flex items-baseline gap-2">
                <span className="text-xs text-textMuted">{summary?.post_filter_cells == null ? 'Cells in dataset' : 'Cells kept at last filter'}</span>
                <strong className="text-lg font-semibold text-success">{count?.toLocaleString() || '—'}</strong>
              </div>
              {(pipelineState?.isSubset || datasetInfo?.isSubset) && !result && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-primary/10 text-primary text-xs font-medium rounded border border-primary/20">
                  <Scissors size={10} /> Subset of a larger dataset
                </span>
              )}
              {Number.isFinite(distributions?.n_features) && <span className="text-xs text-textMuted">{distributions.n_features.toLocaleString()} genes measured</span>}
            </div>
            {(medianMt != null || removed.length > 0) && (
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-textMuted">
                {medianMt != null && <span>Median mitochondrial RNA after filtering: {medianMt}%</span>}
                {removed.length > 0 && <span className="text-danger">
                  {Number.isFinite(removedTotal) ? `Removed ${removedTotal.toLocaleString()} cells. ` : 'Removed: '}
                  Failed {removed.map(([label, value]) => `${label}: ${Number(value).toLocaleString()}`).join(' · ')}
                  {removed.length > 1 && ' (a cell can fail more than one)'}
                </span>}
              </div>
            )}
            {perSampleKept.length > 1 && <QcKeptBySample rows={perSampleKept} />}
            {(() => {
              const warning = qcLossWarning({
                preFilterCells: Number(summary?.pre_filter_cells),
                postFilterCells: Number(count),
              }, false, 'Compare them with the plots below, and change them and click Filter again if needed, before reading much into later steps.');
              return warning && <p role="status" className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">{warning}</p>;
            })()}
            {!result && recordedThresholds && (
              <p className="text-xs text-textMuted mt-2">
                This analysis was filtered at: mitochondrial RNA ≤ {recordedThresholds.mtCutoff}% · genes {recordedThresholds.minFeatures}–{recordedThresholds.maxFeatures} · RNA counts ≥ {recordedThresholds.minCounts}.
              </p>
            )}
            {summary?.message && (
              <p className="text-xs text-textMuted mt-2 flex items-center gap-2">
                <Check size={14} className="text-success" />
                <span>{summary.message}</span>
              </p>
            )}
          </div>
        );
      })()}

      {/* Manual Threshold Controls */}
      <fieldset disabled={!canMutate} className="card p-4 mb-4 border-l-4 border-l-primary relative overflow-hidden disabled:opacity-60">
        <div className="flex flex-col gap-3 mb-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="font-bold flex items-center gap-2 text-text">
            Filtering thresholds
          </h3>
          <p className="text-xs text-textMuted">Keep cells strictly between gene limits, below the mitochondrial limit and above the count limit.</p>
        </div>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="qc-mt" className="block text-xs text-textMuted mb-1.5 font-medium">Most mitochondrial RNA (%)</label>
            <input id="qc-mt" type="number" min="0.1" max="100" step="0.5" value={mtCutoff} aria-invalid={Boolean(validationError)}
              onChange={e => setParam('mtCutoff', e.target.value)}
              className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary transition-colors" />
          </div>
          <div>
            <label htmlFor="qc-minf" className="block text-xs text-textMuted mb-1.5 font-medium">Fewest genes</label>
            <input id="qc-minf" type="number" min="0" step="1" value={minFeatures} aria-invalid={Boolean(validationError)}
              onChange={e => setParam('minFeatures', e.target.value)}
              className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary transition-colors" />
          </div>
          <div>
            <label htmlFor="qc-maxf" className="block text-xs text-textMuted mb-1.5 font-medium">Most genes</label>
            <input id="qc-maxf" type="number" min="1" step="1" value={maxFeatures} aria-invalid={Boolean(validationError)}
              onChange={e => setParam('maxFeatures', e.target.value)}
              className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary transition-colors" />
          </div>
          <div>
            <label htmlFor="qc-minc" className="block text-xs text-textMuted mb-1.5 font-medium">Fewest RNA counts</label>
            <input id="qc-minc" type="number" min="0" step="1" value={minCounts} aria-invalid={Boolean(validationError)}
              onChange={e => setParam('minCounts', e.target.value)}
              className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary transition-colors" />
          </div>
        </div>
        {validationError && <p className="mt-4 text-sm text-danger" role="alert">{validationError}</p>}

        {passing != null && (
          <div className="mt-4 border-t border-border pt-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-textMuted">
              <span>Before filtering <strong className="text-text">{distributions.n_cells?.toLocaleString()}</strong></span>
              {sampled
                ? <span>Preview based on {previewSize.toLocaleString()} cells</span>
                : <span>Would keep <strong className="text-primary">{passing.toLocaleString()}</strong></span>}
            </div>
            {proposed.length > 1 && <QcKeptBySample rows={proposed} preview sampled={sampled} />}
          </div>
        )}
      </fieldset>

      {/* Tabbed Plot Viewer */}
      <div className="card overflow-hidden">
        {/* Tab bar */}
        <div className="flex overflow-x-auto overflow-y-hidden custom-scrollbar border-b border-border bg-black/5 dark:bg-white/5 px-4 pt-2 gap-1" role="group" aria-label="QC distribution views">
          {PLOT_TABS.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActivePlot(tab.id)}
              aria-pressed={activePlot === tab.id}
              className={`shrink-0 whitespace-nowrap px-4 py-2.5 text-xs font-medium transition-colors border-b-2 -mb-[1px]
                ${activePlot === tab.id
                  ? 'text-blue-400 border-blue-400 bg-background/40'
                  : 'text-slate-400 border-transparent hover:text-slate-300 hover:border-slate-600'
                }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Plot area */}
        <div className="p-4 sm:p-6">
          {loadingDist ? (
            <div className="flex flex-col items-center justify-center h-[420px] space-y-4">
              <div className="flex gap-2">
                <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '0ms' }}></div>
                <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '150ms' }}></div>
                <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '300ms' }}></div>
              </div>
              <p className="text-textMuted font-medium animate-pulse">Measuring cell quality…</p>
            </div>
          ) : !distributions ? (
            <div className="flex items-center justify-center h-[420px] text-slate-400 text-sm">
              {!canMutate
                ? 'Detailed QC distributions are private to the analysis owner.'
                : qcUnavailableMessage(error, { datasetInfo, sessionReady })}
            </div>
          ) : activePlot === 'stats' ? (
            <div>


              <div className="space-y-6">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
                  {/* Mitochondrial Block */}
                  <div className="col-span-1 p-4 bg-black/20 rounded-xl border border-border">
                    <h4 className="text-xs font-medium text-slate-400 mb-3">Mitochondrial RNA</h4>
                    <div className="space-y-3">
                      {stats.mt.map((s, i) => (
                        <div key={i} className="flex justify-between items-center bottom-border pb-1 border-border/30">
                          <span className="text-xs text-textMuted">{s.label}</span>
                          <span className="text-sm font-bold text-text font-mono">{s.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Features Block */}
                  <div className="col-span-1 p-4 bg-black/20 rounded-xl border border-border">
                    <h4 className="text-xs font-medium text-slate-400 mb-3">Genes detected</h4>
                    <div className="space-y-3">
                      {stats.features.map((s, i) => (
                        <div key={i} className="flex justify-between items-center bottom-border pb-1 border-border/30">
                          <span className="text-xs text-textMuted">{s.label}</span>
                          <span className="text-sm font-bold text-text font-mono">{s.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Counts Block */}
                  <div className="col-span-1 p-4 bg-black/20 rounded-xl border border-border">
                    <h4 className="text-xs font-medium text-slate-400 mb-3">RNA counts</h4>
                    <div className="space-y-3">
                      {stats.counts.map((s, i) => (
                        <div key={i} className="flex justify-between items-center bottom-border pb-1 border-border/30">
                          <span className="text-xs text-textMuted">{s.label}</span>
                          <span className="text-sm font-bold text-text font-mono">{s.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Global Block */}
                  <div className="col-span-1 p-4 bg-primary/5 rounded-xl border border-primary/20">
                    <h4 className="text-xs font-medium text-primary mb-3">Current thresholds</h4>
                    <div className="space-y-3">
                      {stats.global.map((s, i) => (
                        <div key={i} className="flex justify-between items-center bottom-border pb-1 border-border/30">
                          <span className="text-xs text-blue-400">{s.label}</span>
                          <span className="text-sm font-bold text-blue-400 font-mono">{s.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : currentPlot && (
            <div className="flex flex-col lg:flex-row gap-8">
              {/* Plot Column */}
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-3 justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-2 h-2 rounded-full" style={{ backgroundColor: currentPlot.color }}></div>
                    <h3 className="text-sm font-bold text-text">{currentPlot.title}</h3>
                  </div>
                  {['mt', 'features', 'counts'].includes(activePlot) && (
                    <div className="flex flex-wrap items-center gap-3">
                      {sampleNames.length > 1 && (
                        <label className="flex items-center gap-2 text-xs text-textMuted cursor-pointer hover:text-text transition-colors">
                          <input type="checkbox" checked={splitBySample} onChange={e => setSplitBySample(e.target.checked)} className="rounded border-slate-600 bg-slate-800 text-primary focus:ring-primary focus:ring-offset-slate-900" />
                          Split by sample ({sampleNames.length})
                        </label>
                      )}
                      <label className="flex items-center gap-2 text-xs text-textMuted cursor-pointer hover:text-text transition-colors">
                        <input type="checkbox" checked={zoomY} onChange={e => setZoomY(e.target.checked)} title="Fit the vertical axis to 95% of cells and the cutoffs, so long tails do not flatten the violin" className="rounded border-slate-600 bg-slate-800 text-primary focus:ring-primary focus:ring-offset-slate-900" />
                        Fit axis to most cells
                      </label>
                      <div className="flex items-center gap-3 bg-black/5 dark:bg-black/10 px-3 py-1 rounded-full border border-border/50">
                        <label className="flex items-center gap-2 text-xs text-textMuted cursor-pointer hover:text-text transition-colors">
                          <input type="checkbox" checked={showPoints[activePlot]} onChange={e => setShowPoints({ ...showPoints, [activePlot]: e.target.checked })} className="rounded border-slate-600 bg-slate-800 text-primary focus:ring-primary focus:ring-offset-slate-900" />
                          Show dots
                        </label>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    {['mt', 'features', 'counts', 'scatter'].includes(activePlot) && (showPoints[activePlot] || activePlot === 'scatter') && (
                      <div className="flex items-center gap-2 border border-border/50 rounded-full px-3 py-1 bg-black/5 dark:bg-black/10">
                        <span className="text-xs text-textMuted">Opacity</span>
                        <input
                          type="range" min="0.05" max="1" step="0.05"
                          aria-label="Point opacity"
                          value={pointOpacity[activePlot]} onChange={e => setPointOpacity({ ...pointOpacity, [activePlot]: parseFloat(e.target.value) })}
                          className="w-16 accent-primary"
                        />
                      </div>
                    )}
                    {activePlot === 'scatter' && (
                      <div className="grid grid-cols-[auto_minmax(0,1fr)] sm:flex items-center gap-2 sm:gap-3 text-xs text-textMuted font-medium">
                        <span>Across:</span>
                        <select aria-label="Scatter X axis" className="bg-surface border border-border rounded text-text p-1 px-2 focus:ring-1 focus:ring-primary focus:outline-none" value={scatterX} onChange={e => setScatterX(e.target.value)}>
                          <option value="nCount_RNA">RNA counts</option>
                          <option value="nFeature_RNA">Genes detected</option>
                          <option value="percent.mt">Mitochondrial RNA</option>
                        </select>
                        <span>Up:</span>
                        <select aria-label="Scatter Y axis" className="bg-surface border border-border rounded text-text p-1 px-2 focus:ring-1 focus:ring-primary focus:outline-none" value={scatterY} onChange={e => setScatterY(e.target.value)}>
                          <option value="nCount_RNA">RNA counts</option>
                          <option value="nFeature_RNA">Genes detected</option>
                          <option value="percent.mt">Mitochondrial RNA</option>
                        </select>
                      </div>
                    )}
                  </div>
                </div>
                <div className="h-[500px] bg-black/10 border border-border/50 rounded-xl relative">
                  <Plot
                    preferSvg
                    data={currentPlot.data}
                    layout={currentPlot.layout}
                    config={{ displayModeBar: false, responsive: true }}
                    className="w-full h-full"
                    useResizeHandler
                  />
                </div>
                <p className="text-xs text-textMuted mt-3 italic">{currentPlot.hint}</p>
              </div>

              {/* Side Panel for Individual Violin Plots */}
              {['mt', 'features', 'counts'].includes(activePlot) && (
                <div className="w-full lg:w-64 lg:flex-shrink-0 flex flex-col gap-3">
                  <h3 className="text-sm font-bold text-text mb-2 flex items-center gap-2">
                    Numbers for this plot
                  </h3>
                  <dl className="divide-y divide-border/70 text-xs">
                    {stats[activePlot]?.map((s, i) => (
                      <div key={i} className="flex items-center justify-between gap-3 py-2.5">
                        <dt className="text-textMuted">{s.label}</dt>
                        <dd className="font-semibold text-text font-mono">{s.value}</dd>
                      </div>
                    ))}
                  </dl>
                  {sampleStats && (
                    <div>
                      <h4 className="mt-2 mb-1 text-xs font-semibold text-text">By sample</h4>
                      <table aria-label="Selected measure by sample" className="w-full text-xs">
                        <thead>
                          <tr className="text-left text-textMuted">
                            <th className="py-1 pr-2 font-medium">Sample</th>
                            <th className="py-1 pr-2 text-right font-medium">Median</th>
                            <th className="py-1 text-right font-medium" title={`Cells ${sampleStats.outsideLabel} with the current thresholds`}>Removed</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/70">
                          {sampleStats.rows.map(row => (
                            <tr key={row.name}>
                              <td className="py-1 pr-2 text-text">{row.name}</td>
                              <td className="py-1 pr-2 text-right font-mono text-text">{row.median.toFixed(sampleStats.digits)}{sampleStats.unit}</td>
                              <td className="py-1 text-right font-mono text-textMuted">{row.total ? Math.round((100 * row.outside) / row.total) : 0}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
