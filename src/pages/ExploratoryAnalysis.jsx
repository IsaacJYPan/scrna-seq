import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Plot from '../components/Plot';
import { categoryGridSize } from '../hooks/usePlotGeometry';
import { BarChart3, Loader2, Play, RefreshCw } from 'lucide-react';
import { friendlyColumnName } from '../columnLabels';
import { publicErrorMessage } from '../publicError';
import PageHeader from '../components/PageHeader';
import useExecutionTarget from '../runtime/useExecutionTarget';
import { TARGET_DISCONNECTED_MESSAGE } from '../runtime/executionTarget';
import { displayRunStatus } from '../components/analysisRunDisplay';
import { visibleInterval } from '../hooks/visibleInterval';

const TERMINAL = new Set(['completed', 'failed', 'canceled']);
const WRITE_ROLES = new Set(['owner', 'admin', 'analyst']);
const MAX_FEATURES_PER_RECIPE = 12;

const RECIPES = [
  { value: 'overview', label: 'Overview of the dataset', hint: 'Cells per cluster and per sample, and how cell quality measures are spread.' },
  { value: 'feature_by_group', label: 'A few genes across clusters', hint: 'Average amount of each gene in each cluster, and how many cells make it.' },
  { value: 'metadata_distribution', label: 'Spread of one cell measurement', hint: 'How a number such as genes detected per cell is spread across all cells.' },
  { value: 'group_composition', label: 'Cluster makeup of each sample', hint: 'The share of each sample’s cells that falls in each cluster.' },
];
const RECIPE_LABELS = Object.fromEntries(RECIPES.map(item => [item.value, item.label]));
const GROUP_OPTIONS = [
  { value: 'seurat_clusters', label: 'Clusters' },
  { value: 'ident', label: 'Current cell labels' },
];

const asText = value => String((Array.isArray(value) ? value[0] : value) ?? '');
function columnOptionLabel(name) {
  const friendly = friendlyColumnName(name);
  return friendly ? `${friendly} (${name})` : name;
}

// A choice from the dataset's own columns when they are known; free text
// otherwise, so the page still works before the column list arrives.
function ColumnField({ label, hint, value, onChange, columns }) {
  const known = columns.length > 0;
  return (
    <label className="text-sm font-medium">{label}
      {known ? (
        <select className="input mt-1 w-full" value={columns.includes(value) ? value : ''} onChange={event => onChange(event.target.value)}>
          {!columns.includes(value) && <option value="" disabled>Choose a column</option>}
          {columns.map(name => <option key={name} value={name}>{columnOptionLabel(name)}</option>)}
        </select>
      ) : (
        <input className="input mt-1 w-full" value={value} onChange={event => onChange(event.target.value)} />
      )}
      {hint && <span className="mt-1 block text-xs font-normal text-textMuted">{hint}</span>}
    </label>
  );
}

// Enough distinct colours that a typical annotation (up to 20 groups) does not repeat.
const GROUP_COLORS = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf',
  '#aec7e8', '#ffbb78', '#98df8a', '#ff9896', '#c5b0d5', '#c49c94', '#f7b6d2', '#c7c7c7', '#dbdb8d', '#9edae5',
];

const columnName = field => friendlyColumnName(field) || field || 'value';

const SAMPLE_FIELDS = new Set(['sample_id', 'sample', 'orig.ident']);

// Plain titles written from what each chart shows; the server's titles name
// raw columns and stay in the saved result for agents and exports.
export function panelTitle(panel) {
  const field = asText(panel?.field);
  if (panel?.type === 'histogram') return columnName(field);
  if (panel?.type === 'composition') return SAMPLE_FIELDS.has(field) ? 'Cluster makeup of each sample' : `Cluster makeup of each value of: ${columnName(field)}`;
  if (panel?.type === 'feature_group' && /^Feature expression by group$/.test(asText(panel?.title))) return 'Genes across clusters';
  if (panel?.type === 'bar' && field === 'seurat_clusters') return 'Cells in each cluster';
  if (panel?.type === 'bar' && SAMPLE_FIELDS.has(field)) return 'Cells in each sample';
  if (panel?.type === 'bar' && field) return `Cells for each value of: ${columnName(field)}`;
  return asText(panel?.title);
}

function compositionPlot(rows) {
  const labels = [...new Set(rows.map(row => row.label).filter(Boolean))];
  const conditionOf = new Map(rows.filter(row => row.condition).map(row => [row.label, row.condition]));
  // Keep samples of one condition together so composition shifts read left to right.
  labels.sort((a, b) => (conditionOf.get(a) || '').localeCompare(conditionOf.get(b) || '') || a.localeCompare(b, undefined, { numeric: true }));
  const tick = label => (conditionOf.has(label) ? `${label}<br>${conditionOf.get(label)}` : label);
  // Wide enough for the longest name on one line; past the page width, slant them.
  const longest = Math.max(4, ...labels.map(label => Math.max(label.length, (conditionOf.get(label) || '').length)));
  const slotWidth = Math.min(160, Math.max(70, longest * 7 + 16));
  const slanted = 260 + labels.length * slotWidth > 1000;
  const groups = [...new Set(rows.map(row => row.group).filter(Boolean))];
  const byKey = new Map(rows.map(row => [`${row.label}\u0000${row.group}`, row]));
  return {
    data: groups.map((group, index) => ({
      type: 'bar',
      name: group,
      x: labels.map(tick),
      y: labels.map(label => (byKey.get(`${label}\u0000${group}`)?.fraction ?? 0) * 100),
      customdata: labels.map(label => byKey.get(`${label}\u0000${group}`)?.count ?? 0),
      marker: { color: GROUP_COLORS[index % GROUP_COLORS.length] },
      hovertemplate: `%{x}<br>${group}: %{y:.1f}% (%{customdata:,} cells)<extra></extra>`,
    })),
    // One slot per bar sized to its name, so one or two samples are not stretched page-wide.
    layout: {
      barmode: 'stack',
      bargap: 0.25,
      width: Math.min(1000, 260 + labels.length * slotWidth),
      height: 480,
      xaxis: { type: 'category', tickangle: slanted ? -40 : 0, automargin: true },
      yaxis: { title: { text: 'Percent of cells' }, range: [0, 100] },
      legend: { font: { size: 11 }, title: { text: 'Cluster' } },
    },
    fixedSize: true,
  };
}

export function panelPlot(panel) {
  const rows = Array.isArray(panel?.rows) ? panel.rows : [];
  if (panel?.type === 'composition') return compositionPlot(rows);
  if (panel?.type === 'feature_group') {
    const features = [...new Set(rows.map(row => row.feature).filter(Boolean))];
    const groups = [...new Set(rows.map(row => row.group).filter(Boolean))];
    const byKey = new Map(rows.map(row => [`${row.feature}\u0000${row.group}`, row]));
    return {
      data: [{
        type: 'heatmap',
        x: groups,
        y: features,
        z: features.map(feature => groups.map(group => byKey.get(`${feature}\u0000${group}`)?.average ?? null)),
        customdata: features.map(feature => groups.map(group => byKey.get(`${feature}\u0000${group}`)?.pctDetected ?? null)),
        colorscale: 'Viridis',
        hovertemplate: '%{y} · %{x}<br>Average expression: %{z:.3f}<br>Cells making it: %{customdata:.1f}%<extra></extra>',
      }],
      // Cluster names such as "12" are labels, not positions: show every one.
      layout: (() => {
        const size = categoryGridSize({ rows: features, columns: groups, available: 520, minCell: 18, maxCell: 44, top: 55, right: 90 });
        return {
          width: size.width, height: size.height, margin: size.margin,
          xaxis: { type: 'category', tickmode: 'linear', dtick: 1, tickangle: size.tickangle },
          yaxis: { type: 'category', autorange: 'reversed' },
        };
      })(),
      fixedSize: true,
    };
  }
  if (panel?.type === 'histogram') {
    return {
      data: [{
        type: 'bar',
        x: rows.map(row => (Number(row.start) + Number(row.end)) / 2),
        y: rows.map(row => row.count),
        marker: { color: '#2563eb' },
        hovertemplate: 'Around %{x:.3f}<br>Cells: %{y}<extra></extra>',
      }],
      layout: { xaxis: { title: { text: columnName(asText(panel.field)) } }, yaxis: { title: { text: 'Cells' } }, bargap: 0.05 },
    };
  }
  if (SAMPLE_FIELDS.has(asText(panel?.field))) {
    // Sample names are long: lay the bars sideways so every name reads in full.
    return {
      data: [{
        type: 'bar',
        orientation: 'h',
        y: rows.map(row => row.label),
        x: rows.map(row => row.count),
        marker: { color: '#0f766e' },
        hovertemplate: '%{y}<br>Cells: %{x}<extra></extra>',
      }],
      layout: {
        yaxis: { type: 'category', automargin: true, autorange: 'reversed', title: { text: '' } },
        xaxis: { title: { text: 'Cells' } },
      },
    };
  }
  return {
    data: [{
      type: 'bar',
      x: rows.map(row => row.label),
      y: rows.map(row => row.count),
      marker: { color: '#0f766e' },
      hovertemplate: '%{x}<br>Cells: %{y}<extra></extra>',
    }],
    layout: {
      xaxis: { type: 'category', title: { text: asText(panel?.field) === 'seurat_clusters' ? 'Cluster' : columnName(asText(panel?.field)) } },
      yaxis: { title: { text: 'Cells' } },
    },
  };
}

export default function ExploratoryAnalysis({
  currentWs,
  datasetInfo,
  objectId,
  userEmail,
  userId,
  theme = 'light',
  callApi,
  sessionReady,
}) {
  const { blocked } = useExecutionTarget();
  const [recipe, setRecipe] = useState('overview');
  const [features, setFeatures] = useState('MS4A1, CD3D, LST1');
  const [groupBy, setGroupBy] = useState('seurat_clusters');
  const [metadataField, setMetadataField] = useState('nFeature_RNA');
  const [splitField, setSplitField] = useState('sample_id');
  const [job, setJob] = useState(null);
  const [artifacts, setArtifacts] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [columns, setColumns] = useState({ numeric: [], categories: [] });

  useEffect(() => {
    if (!sessionReady || !callApi) return undefined;
    let current = true;
    callApi('/object-info', {}, { useCache: false })
      .then(info => {
        if (!current || !info || info.error) return;
        const cols = Array.isArray(info.meta_cols) ? info.meta_cols : [];
        const named = cols.map(col => ({ name: asText(col.name), type: asText(col.type) })).filter(col => col.name);
        setColumns({
          numeric: named.filter(col => col.type === 'numeric').map(col => col.name),
          categories: named.filter(col => col.type !== 'numeric').map(col => col.name),
        });
      })
      .catch(() => {});
    return () => { current = false; };
  }, [sessionReady, callApi]);

  // Start the column choices on columns this dataset actually has.
  useEffect(() => {
    if (columns.numeric.length && !columns.numeric.includes(metadataField)) setMetadataField(columns.numeric[0]);
    if (columns.categories.length && !columns.categories.includes(splitField)) {
      const preferred = ['sample_id', 'sample', 'orig.ident', 'condition'].find(name => columns.categories.includes(name));
      setSplitField(preferred || columns.categories[0]);
    }
  }, [columns]); // eslint-disable-line react-hooks/exhaustive-deps

  const projectId = datasetInfo?.projectId || currentWs?.selectedProjectId || null;
  const analysisObjectId = objectId || datasetInfo?.id || null;
  const project = (currentWs?.projects || []).find(item => item.id === projectId);
  const ownsObject = !datasetInfo?.ownerUserId || Number(datasetInfo.ownerUserId) === Number(userId);
  const canWrite = WRITE_ROLES.has(project?.role);
  const canLaunch = canWrite && ownsObject;
  const summaryArtifact = artifacts.find(item => item.artifactType === 'exploration_summary');
  const summary = summaryArtifact?.metadata?.summary || null;

  const requestedFeatures = useMemo(
    () => [...new Set(features.split(',').map(value => value.trim()).filter(Boolean))],
    [features],
  );
  const params = useMemo(() => {
    // The server's largest group budget, so typical cluster counts are not cut.
    const base = { recipe, maxGroups: 32, histogramBins: 24 };
    if (recipe === 'feature_by_group') {
      return {
        ...base,
        features: requestedFeatures.slice(0, MAX_FEATURES_PER_RECIPE),
        groupBy,
      };
    }
    if (recipe === 'metadata_distribution') return { ...base, metadataField: metadataField.trim() };
    if (recipe === 'group_composition') return { ...base, metadataField: splitField.trim(), groupBy };
    return base;
  }, [requestedFeatures, groupBy, metadataField, splitField, recipe]);

  const refresh = useCallback(async (jobId) => {
    const api = window.electronAPI || {};
    if (!projectId || !jobId || !api.getProjectJob) return null;
    const [nextJob, nextArtifacts] = await Promise.all([
      api.getProjectJob(projectId, jobId),
      api.listProjectJobArtifacts(projectId, jobId),
    ]);
    setJob(nextJob);
    setArtifacts(Array.isArray(nextArtifacts) ? nextArtifacts : []);
    return nextJob;
  }, [projectId]);

  useEffect(() => {
    if (blocked || !job?.id || TERMINAL.has(job.status)) return undefined;
    return visibleInterval(() => refresh(job.id).catch(() => {}), 2000);
  }, [job?.id, job?.status, refresh, blocked]);

  const launch = async () => {
    setError('');
    if (blocked) return setError(TARGET_DISCONNECTED_MESSAGE);
    if (!userEmail || !projectId || !analysisObjectId) return setError('Open a dataset first.');
    if (!canWrite) return setError('Your project role cannot start analyses.');
    if (!ownsObject) return setError('Create a branch from this saved version in your private analysis workspace before exploring it.');
    if (recipe === 'feature_by_group' && params.features.length === 0) return setError('Enter at least one gene.');
    if ((recipe === 'metadata_distribution' || recipe === 'group_composition') && !params.metadataField) return setError('Choose a column first.');
    const api = window.electronAPI || {};
    if (!api.createExploratoryAnalysisJob) return setError('Summaries are not available here.');
    setBusy(true);
    setArtifacts([]);
    let submitted = false;
    try {
      const created = await api.createExploratoryAnalysisJob(projectId, analysisObjectId, params);
      submitted = true;
      setJob(created);
      await refresh(created.id);
    } catch (requestError) {
      const hint = {
        feature_by_group: 'Check gene symbols in Gene expression and confirm the grouping column in Inspect.',
        metadata_distribution: 'Choose a numeric measurement listed in Inspect under Cell information.',
        group_composition: 'Check the grouping and sample columns in Inspect under Cell information.',
      }[recipe] || 'Check that the dataset has a saved version in Runs & results.';
      setError(publicErrorMessage(requestError, submitted
        ? 'The run started. Check Runs & results for its status before retrying.'
        : 'Could not start the summary. ' + hint));
    } finally {
      setBusy(false);
    }
    return undefined;
  };

  return (
    <div className="page-scroll custom-scrollbar text-text">
      <div className="page-column space-y-5">
        <PageHeader title="Exploratory analysis" icon={BarChart3} description="Explore cell counts, distributions and gene expression by group." />
        {blocked && <p role="status" className="rounded border border-amber-300 p-3 text-sm">{TARGET_DISCONNECTED_MESSAGE} Charts already shown stay here.</p>}

        {!canLaunch && (
          <div role="note" className="rounded-lg border border-primary/25 bg-primary/5 p-3 text-sm text-textMuted">
            {canWrite
              ? 'This dataset belongs to a collaborator. Make your own branch of it to run summaries.'
              : 'You can view this project but not run new summaries in it.'}
          </div>
        )}
        <fieldset disabled={blocked || !canLaunch || busy} className="grid gap-4 rounded-xl border border-border bg-surface p-4 md:grid-cols-3 disabled:opacity-60">
          <label className="text-sm font-medium">What to look at
            <select className="input mt-1 w-full" value={recipe} onChange={event => setRecipe(event.target.value)}>
              {RECIPES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
            <span className="mt-1 block text-xs font-normal text-textMuted">{RECIPES.find(item => item.value === recipe)?.hint}</span>
          </label>
          {recipe === 'feature_by_group' && <>
            <label className="text-sm font-medium md:col-span-1">Genes
              <input className="input mt-1 w-full" value={features} onChange={event => setFeatures(event.target.value)} />
              <span className="mt-1 block text-xs font-normal text-textMuted">Separate with commas, up to {MAX_FEATURES_PER_RECIPE}.</span>
              {requestedFeatures.length > MAX_FEATURES_PER_RECIPE && (
                <span role="status" className="mt-1 block text-xs font-normal text-amber-800 dark:text-amber-200">
                  Only the first {MAX_FEATURES_PER_RECIPE} genes will be used: {requestedFeatures.slice(MAX_FEATURES_PER_RECIPE).join(', ')} will be left out.
                </span>
              )}
            </label>
            <label className="text-sm font-medium">Compare across
              <select className="input mt-1 w-full" value={groupBy} onChange={event => setGroupBy(event.target.value)}>
                {GROUP_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
          </>}
          {recipe === 'group_composition' && <>
            <ColumnField label="One bar for each" hint="Usually the sample or condition column." value={splitField} onChange={setSplitField} columns={columns.categories} />
            <label className="text-sm font-medium">Split each bar into
              <select className="input mt-1 w-full" value={groupBy} onChange={event => setGroupBy(event.target.value)}>
                {GROUP_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
          </>}
          {recipe === 'metadata_distribution' && <ColumnField label="Measurement" value={metadataField} onChange={setMetadataField} columns={columns.numeric} />}
          <div className="flex items-start md:pt-6">
            <button type="button" className="btn btn-primary flex items-center gap-2" onClick={launch} disabled={blocked || busy || !canLaunch}>
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />} Make charts
            </button>
          </div>
        </fieldset>

        {job?.status && (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm">
            <span className="text-textMuted">{RECIPE_LABELS[summary?.recipe || job.params?.recipe] || 'Charts'}</span>
            <span className="ml-auto text-xs font-semibold text-textMuted">{displayRunStatus(job.status, 'Preparing')}</span>
            {job?.id && <button className="btn btn-secondary p-2" onClick={() => refresh(job.id)} aria-label="Check again"><RefreshCw size={14} /></button>}
          </div>
        )}
        {error && <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</div>}

        {summary && <>
          <div className="grid gap-4 lg:grid-cols-2">
            {(summary.panels || []).map((panel, index) => {
              const plot = panelPlot(panel);
              return <div key={`${panel.title}-${index}`} className={`overflow-x-auto rounded-xl border border-border bg-surface p-3${panel.type === 'composition' ? ' lg:col-span-2' : ''}`}>
                <Plot
                  data={plot.data}
                  layout={{ title: { text: panelTitle(panel), font: { size: 15 } }, height: 360, margin: { l: 70, r: 20, t: 55, b: 70 }, paper_bgcolor: 'transparent', plot_bgcolor: 'transparent', font: { color: theme === 'dark' ? '#e2e8f0' : '#0f172a' }, ...(plot.layout || {}) }}
                  config={{ responsive: !plot.fixedSize, displaylogo: false }}
                  useResizeHandler={!plot.fixedSize}
                  className={plot.fixedSize ? 'mx-auto' : undefined}
                  style={plot.fixedSize ? { width: plot.layout.width, height: plot.layout.height } : { width: '100%' }}
                />
              </div>;
            })}
          </div>
        </>}
      </div>
    </div>
  );
}
