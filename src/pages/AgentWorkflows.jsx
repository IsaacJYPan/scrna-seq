import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { publicErrorMessage, studyDecisionMessage } from '../publicError';
import AgentRunNotebook from '../components/AgentRunNotebook';
import ExactDetails from '../components/ExactDetails';
import InfoTip from '../components/InfoTip';
import AgentMarkdown from '../components/AgentMarkdown';
import AgentRunTable from '../components/AgentRunTable';
import { SEURAT_PARAMETER_LABELS } from '../components/SeuratPipelineSettings';
import StudyColumnField, { trimLabelMap } from '../components/StudyColumnField';
import { apiUrl } from '../api';
import useComputeRunner from '../runtime/useComputeRunner';
import { formatDateTime, formatDay } from '../dates';
import { visibleInterval } from '../hooks/visibleInterval';


// Notes the agents running a study wrote after its first trial: their
// reasoning and recommendation, shown beside the trials they judged.
export function studyNotes(cells, studyRuns) {
  const agents = new Set(studyRuns.map((r) => r.agent?.principalId).filter(Boolean));
  const start = Math.min(...studyRuns.map((r) => Date.parse(r.createdAt)).filter(Number.isFinite));
  if (!agents.size || !Number.isFinite(start)) return [];
  return (cells || []).filter((cell) => cell.kind === 'note' && agents.has(cell.agent?.principalId)
    && Date.parse(cell.createdAt) >= start);
}

const RUN_POLL_MS = 10000;
// Agents start runs from outside this page; check for new ones while a study is open.
const OPEN_STUDY_POLL_MS = 30000;

export function runningFor(startedAt, now = Date.now()) {
  const started = Date.parse(startedAt || '');
  if (!Number.isFinite(started)) return '';
  const minutes = Math.max(0, Math.floor((now - started) / 60000));
  return minutes < 1 ? 'under a minute' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

// The same study on the current release of its workflow: same inputs, choices,
// fixed settings, limits and rule. Used after an update supersedes releases.
export function recreateStudyBody(study, currentRelease) {
  const body = { name: study.name, releaseId: currentRelease.id, maxTrials: study.maxTrials };
  if (study.objective) body.objective = study.objective;
  const input = study.inputs?.[0] || {};
  if (study.sourceStudyId) body.sourceStudyId = study.sourceStudyId;
  else if (input.sourceJobId && input.analysisObjectId) body.sourceAnalysisObjectId = input.analysisObjectId;
  else body.datasetIds = (study.inputs || []).map((i) => i.datasetId).filter(Boolean);
  if (Object.keys(study.variations || {}).length) body.variations = study.variations;
  if (Object.keys(study.fixedParameters || {}).length) body.fixedParameters = study.fixedParameters;
  if (study.selectionRule) body.selectionRule = study.selectionRule;
  if (study.executionTarget === 'slurm') body.executionTarget = 'slurm';
  return body;
}
// Where a trial's result is worth looking at first: a clustering opens on its
// UMAP, a QC-only run on Quality control; anything else on Projects.
const CLUSTERING_RELEASES = new Set(['seurat-qc-cluster', 'seurat-multisample', 'spatial-seurat']);
export function resultView(run) {
  if (!CLUSTERING_RELEASES.has(run?.release?.key)) return undefined;
  const stage = run?.summary?.completedStage || run?.choices?.stopAfter;
  return stage === 'qc' ? 'qc' : stage === 'normalize' || stage === 'pca' ? 'pca' : 'umap';
}
// Releases whose result is a table a person can page through on the run row.
// Releases whose result carries a rendered figure a person can look at first.
const FIGURE_RELEASES = new Set(['standard-figures', 'study-workbench']);
const TABLE_RELEASES = new Set(['seurat-markers', 'pathway-gsea', 'cellchat-single-context', 'condition-pseudobulk']);
const OTHER_PARAMETER_LABELS = {
  recipe: 'Figure', featureNames: 'Genes', contrastId: 'Contrast', species: 'Species',
  groupMap: 'Cluster groups (optional)', conditionName: 'Condition (optional)', targetGroup: 'Target population (optional)',
};
// What a free-text design field expects, shown under it.
const DESIGN_HINTS = {
  groupMap: 'Merge clusters into named groups: cluster=group pairs separated by semicolons, e.g. 0=T cells;1=T cells;2=B cells. Leave empty to use the clusters or labels as they are.',
  conditionName: 'One condition by its name on Study design; Cell communication needs it. Leave empty for all conditions.',
  targetGroup: 'One population as named in the cell-type labels; Pathways needs it. Leave empty for all populations.',
};
// On a release that offers several figures, these settings belong to only
// some of them; setting one rules out the figures that do not take it.
const FIGURE_SETTING_HINTS = {
  contrastId: 'Only Condition DE figures and Pathways use a contrast. Leave it unset to allow the other figures; a study cannot offer both.',
  species: 'Only Pathways and Cell communication use it. Leave it unset to allow the other figures.',
};
// Readable names for enum choices a person ticks; unknown values show as-is.
const ENUM_LABELS = {
  recipe: {
    figure_umap: 'UMAP', figure_dot: 'Dot plot', figure_feature: 'Feature plot', figure_heatmap: 'Heatmap',
    figure_qc: 'QC violins', figure_pca: 'PCA elbow', figure_spatial: 'Tissue map',
    study_composition: 'Cell-type composition', study_expression: 'Expression by condition', study_qc: 'QC by sample',
    study_de: 'Condition DE figures', study_pathways: 'Pathways', study_communication: 'Cell communication',
  },
  integrationMethod: { none: 'None', cca: 'Seurat CCA', rpca: 'Seurat RPCA', harmony: 'Harmony' },
  integrationBatch: { sample: 'Sample', donor: 'Donor', batch: 'Batch' },
};
const enumLabel = (param, value) => ENUM_LABELS[param]?.[value] || String(value);
// Gene lists are typed as 'CD3E, MS4A1' or one per line; the API takes 'CD3E,MS4A1'.
export const normalizeGeneList = (text) => String(text || '').split(/[\s,;]+/).map((g) => g.trim()).filter(Boolean).join(',');
const paramLabel = (name, spec) => spec?.label || SEURAT_PARAMETER_LABELS[name] || OTHER_PARAMETER_LABELS[name] || name;

// Human side of approved agent execution (docs/spec.md phase 2): approve exact
// workflow releases, define studies agents may work in, and accept results.
// Every rule is enforced server-side; this panel only displays and requests.

const NO_API = Object.freeze({});
const STATE_TONE = {
  candidate_ready: 'border-success/30 bg-success/10 text-success',
  queued: 'border-border text-textMuted',
  running: 'border-primary/30 bg-primary/10 text-primary',
  quarantined: 'border-warning/40 bg-warning/10 text-text',
  failed: 'border-danger/30 bg-danger/10 text-danger',
};

const METRIC_LABELS = {
  nCells: 'Cells', nFeatures: 'Features', nClusters: 'Clusters', nVariableFeatures: 'Variable features',
  preFilterCells: 'Cells before QC', postFilterCells: 'Cells after QC', nGroups: 'Groups', nMarkersTotal: 'Markers',
  n_cells: 'Cells', n_features: 'Features', n_clusters: 'Clusters', cells: 'Cells', clusters: 'Clusters',
  resolution: 'Resolution', used_seed: 'Seed', normalization_method: 'Normalization',
  clustersOneCondition: 'Clusters of one condition', clustersOneSample: 'Clusters of one sample',
  integrationMethod: 'Integration', integrationBatch: 'Integrated by',
  n_labels: 'Labels', cells_unmapped: 'Unmapped cells', cell_types_tested: 'Cell types tested', total_significant: 'Significant genes',
};
// Summary fields that only repeat a parameter the trial chose.
const SUMMARY_ECHOES = { resolution: 'clusterResolution', recipe: 'recipe', integrationMethod: 'integrationMethod', integrationBatch: 'integrationBatch' };
const METRIC_ORDER = ['nCells', 'n_cells', 'cells', 'nFeatures', 'n_features', 'nClusters', 'n_clusters', 'clusters', 'clustersOneCondition', 'nGroups', 'nMarkersTotal', 'n_labels', 'cells_unmapped', 'cell_types_tested', 'total_significant'];
// Summary fields a selection rule can rank by, per workflow job type.
// Mirrors the server's selection: best finished trial by the study's rule, earliest on ties.
function pickByRule(rule, runs) {
  if (!rule) return null;
  let best = null;
  for (const r of runs) {
    const v = r.state === 'candidate_ready' ? r.summary?.[rule.metric] : undefined;
    if (typeof v !== 'number') continue;
    if (!best || (rule.goal === 'min' ? v < best.v : v > best.v) || (v === best.v && r.trialNumber < best.trial)) best = { id: r.id, v, trial: r.trialNumber };
  }
  return best?.id || null;
}

function groupByStudy(runs) {
  const groups = new Map();
  for (const r of runs) {
    if (!groups.has(r.studyId)) groups.set(r.studyId, []);
    groups.get(r.studyId).push(r);
  }
  for (const list of groups.values()) list.sort((a, b) => a.trialNumber - b.trialNumber);
  return [...groups.entries()];
}

// Show the summary fields that differ between trials or that are always worth comparing.
function metricColumns(runs) {
  const keys = new Set(runs.flatMap((r) => Object.keys(r.summary || {})));
  const shown = METRIC_ORDER.filter((k) => keys.has(k));
  for (const k of keys) {
    if (shown.includes(k) || shown.length >= 6) continue;
    const values = new Set(runs.filter((r) => r.summary).map((r) => String(r.summary[k])));
    if (values.size > 1) shown.push(k);
  }
  return shown;
}

function formatMetric(value) {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(3);
  return String(value);
}

function parseValues(text, spec) {
  return text.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    if (spec?.type === 'enum') {
      const match = spec.values.find((value) => String(value) === part);
      return match === undefined ? part : match;
    }
    if (spec?.type === 'bool') return part === 'true';
    const n = Number(part);
    return Number.isFinite(n) ? n : part;
  });
}

function RuntimeDriftNotice({ runtime }) {
  const changes = [
    ...(runtime.rVersion ? [`R ${runtime.rVersion.pinned} → ${runtime.rVersion.running}`] : []),
    ...(runtime.added || []).map((p) => `installed ${p}`),
    ...(runtime.removed || []).map((p) => `removed ${p}`),
    ...(runtime.changed || []),
  ];
  return (
    <div role="alert" className="rounded border border-warning/40 bg-warning/10 p-3 text-sm text-text">
      <p className="font-semibold">The analysis R has changed since its runtime was pinned</p>
      <p className="mt-1 text-textMuted">
        Approved workflows will be refused until an administrator pins the current runtime
        (<code>node scripts/pin-local-runtime.js</code>) and restarts; approve releases after that.
      </p>
      {changes.length > 0 && <p className="mt-1 text-xs text-textMuted">Changes: {changes.join(', ')}.</p>}
    </div>
  );
}

// Saved-result names usually carry their date already; add the time only when
// two options would otherwise read the same.
const NAME_HAS_DATE = /\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b/;
function savedResultBase(o) {
  return `${o.name || 'Saved result'}${o.datasetName && !String(o.name || '').includes(o.datasetName) ? ` · ${o.datasetName}` : ''}${o.resolution != null && !String(o.name || '').includes(`resolution ${o.resolution}`) ? ` · resolution ${o.resolution}` : ''}`;
}
export function savedResultLabel(o, all = []) {
  const base = savedResultBase(o);
  const clashes = all.filter((other) => savedResultBase(other) === base).length > 1;
  if (!o.createdAt) return base;
  if (!clashes) return NAME_HAS_DATE.test(base) ? base : `${base} · ${formatDay(o.createdAt)}`;
  return `${base} · ${new Date(o.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
}

export default function AgentWorkflows({ projectId, role, onChanged, onOpenResult, refreshToken = 0 }) {
  // Where agent runs of a study execute: the sponsor's connected computer when
  // analyses run on runners, otherwise this installation's worker.
  const compute = useComputeRunner(projectId);
  const localTargetLabel = compute && compute.mode !== 'server'
    ? (compute.runner ? `your computer "${compute.runner.name}"` : compute.mode === 'runner' ? 'your computer (none connected)' : 'this installation')
    : 'this installation';
  const api = window.electronAPI || NO_API;
  const mounted = useRef(true);
  // Set on every mount: StrictMode mounts, unmounts and remounts in development.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [releases, setReleases] = useState([]);
  const [canApprove, setCanApprove] = useState(false);
  const [studies, setStudies] = useState([]);
  const [ownResults, setOwnResults] = useState([]);
  const [query, setQuery] = useState('');
  const [show, setShow] = useState('all');
  // The project whose release filter is settled (by its first load or by the person).
  const showChosen = useRef(null);
  const [runs, setRuns] = useState([]);
  const [notebookCells, setNotebookCells] = useState([]);
  const [datasets, setDatasets] = useState([]);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  // Which action the error belongs to, so it shows next to that action.
  const [errorAt, setErrorAt] = useState(null);
  const [form, setForm] = useState({ name: '', releaseId: '', datasetIds: [], sourceStudyId: '', param: '', values: '', fixed: {}, genes: {}, sheet: {}, maxTrials: 4, executionTarget: 'local', ruleMetric: '', ruleGoal: 'max' });
  const [slurm, setSlurm] = useState(null);
  const [steps, setSteps] = useState({});
  const [openFigure, setOpenFigure] = useState(null);
  const [contrasts, setContrasts] = useState([]);
  const toggleSteps = async (releaseId) => {
    if (steps[releaseId]) { setSteps(({ [releaseId]: _gone, ...rest }) => rest); return; }
    try {
      const res = await api.getWorkflowReleaseSteps(projectId, releaseId);
      if (mounted.current) setSteps((s) => ({ ...s, [releaseId]: res }));
    } catch (err) {
      if (mounted.current) { setErrorAt(null); setError(publicErrorMessage(err?.message, 'The analysis steps could not be loaded.')); }
    }
  };
  const canWrite = role === 'owner' || role === 'admin' || role === 'analyst';

  const load = useCallback(async () => {
    if (!projectId || !api.listWorkflowReleases) return;
    try {
      const [rel, st, rn, ds] = await Promise.all([
        api.listWorkflowReleases(projectId), api.listStudies(projectId), api.listAgentRuns(projectId),
        api.listDatasets ? api.listDatasets(projectId) : Promise.resolve([]),
      ]);
      if (!mounted.current) return;
      setReleases(rel?.releases || []);
      // With some releases approved, those are what a sponsor works with; the
      // full catalogue stays one click away and the person's choice sticks.
      // Decided once, on the first load: approving a release later must not
      // hide the rest of the list.
      if (showChosen.current !== projectId) {
        showChosen.current = projectId;
        setShow((rel?.releases || []).some((r) => r.approval) ? 'approved' : 'all');
      }
      setCanApprove(Boolean(rel?.canApprove));
      setStudies(st?.studies || []);
      setOwnResults(st?.ownResults || []);
      setRuns(rn?.runs || []);
      if (api.getAgentNotebook) {
        const book = await api.getAgentNotebook(projectId).catch(() => null);
        if (mounted.current) setNotebookCells(book?.cells || []);
      }
      setDatasets(Array.isArray(ds) ? ds.filter((d) => d.uploadStatus === 'uploaded') : []);
      if (api.listConditionContrasts) {
        const found = await api.listConditionContrasts(projectId).catch(() => []);
        if (mounted.current) setContrasts(Array.isArray(found) ? found : []);
      }
      if (api.listComputeTargets) {
        const targets = await api.listComputeTargets(projectId).catch(() => null);
        if (mounted.current) setSlurm((targets?.targets || []).find((t) => t.name === 'slurm' && t.available) || null);
      }
    } catch (err) {
      if (mounted.current) { setErrorAt(null); setError(publicErrorMessage(err?.message, 'Approved workflows are unavailable.')); }
    }
  }, [api, projectId]);

  useEffect(() => { load(); }, [load, refreshToken]);
  // Approvals are made against the pinned runtime. If the running R has since
  // changed, every approved run would be refused, so say so up front.
  const [runtime, setRuntime] = useState(null);
  useEffect(() => {
    if (!projectId || !api.getWorkflowRuntime) return undefined;
    let active = true;
    api.getWorkflowRuntime(projectId).then((status) => { if (active) setRuntime(status || null); }).catch(() => {});
    return () => { active = false; };
  }, [api, projectId, refreshToken]);
  // Agents submit runs from outside this page; keep their progress current
  // while any run is still on its way.
  const inFlight = runs.some((r) => ['queued', 'running', 'cancel_requested'].includes(r.state));
  const anyStudyOpen = studies.some((st) => st.status === 'open');
  useEffect(() => {
    if (!inFlight && !anyStudyOpen) return undefined;
    return visibleInterval(load, inFlight ? RUN_POLL_MS : OPEN_STUDY_POLL_MS);
  }, [inFlight, anyStudyOpen, load]);

  const act = async (key, action) => {
    setBusy(key);
    setError(null);
    try {
      await action();
      await load();
      if (onChanged) onChanged();
    } catch (err) {
      setErrorAt(key);
      setError(studyDecisionMessage(err, 'The request was rejected.'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const releaseOrder = React.useRef({ ids: '', rank: new Map() });
  const approved = releases.filter((r) => r.approval);
  const selected = releases.find((r) => r.id === (form.releaseId || approved[0]?.id));
  // A follow-on release runs on an earlier result: the accepted result of a study
  // of another release, or the person's own saved pipeline result.
  const composedInput = selected?.inputs?.[0]?.kind === 'analysis_object' ? selected.inputs[0] : null;
  const composedFrom = composedInput ? (Array.isArray(composedInput.fromReleases) ? composedInput.fromReleases : []) : null;
  const releaseKey = (id) => releases.find((r) => r.id === id)?.key;
  const sourceStudies = composedFrom ? studies.filter((s) => s.acceptedRunId && composedFrom.includes(s.releaseKey || releaseKey(s.releaseId))) : [];
  // Results the person saved from pipelines they ran themselves.
  const composedJobTypes = composedFrom ? composedFrom.map((key) => releases.find((r) => r.key === key)?.jobType).filter(Boolean) : [];
  const sourceOwn = composedFrom ? ownResults.filter((o) => composedJobTypes.includes(o.jobType)
    && (!composedInput.requiresStage || ['cluster', 'umap'].includes(o.stopAfter))) : [];
  const ownName = (o) => savedResultLabel(o, sourceOwn);
  // The chosen input's recorded cell metadata columns (newer results only).
  const inputColumns = !form.sourceStudyId ? []
    : form.sourceStudyId.startsWith('ao_') ? (ownResults.find((o) => o.analysisObjectId === form.sourceStudyId)?.cellMetadata || [])
      : (studies.find((st) => st.id === form.sourceStudyId)?.acceptedCellMetadata || []);
  // Approved releases come first, ranked once per list of releases: approving or
  // revoking one in place must not move the row under the pointer.
  const idsKey = releases.map((r) => r.id).join(',');
  if (releaseOrder.current.ids !== idsKey) {
    const ranked = [...releases].sort((a, b) => Number(Boolean(b.approval)) - Number(Boolean(a.approval)));
    releaseOrder.current = { ids: idsKey, rank: new Map(ranked.map((r, index) => [r.id, index])) };
  }
  const needle = query.trim().toLowerCase();
  const shownReleases = releases
    .filter((r) => show === 'all' || (show === 'approved' ? r.approval : !r.approval))
    .filter((r) => !needle || [r.title, r.key, r.jobType, r.method?.category].some((v) => String(v || '').toLowerCase().includes(needle)))
    .sort((a, b) => releaseOrder.current.rank.get(a.id) - releaseOrder.current.rank.get(b.id));
  const studyName = (id) => studies.find((s) => s.id === id)?.name || id;
  const slurmAllowed = slurm && ['seurat.pipeline.v1', 'deg.find_markers.v1', 'enrichment.gsea.v1', 'condition.pseudobulk_de.v1'].includes(selected?.jobType);
  const inputFileTypes = selected?.inputs?.[0]?.fileTypes || ['tenx_h5'];
  const inputDatasets = datasets.filter((d) => !d.fileType || inputFileTypes.includes(d.fileType));
  const schemaEntries = Object.entries(selected?.parameterSchema || {});
  // Design choices (columns, gene lists, label maps) are fixed by a person.
  const designParams = schemaEntries.filter(([, spec]) => spec.role === 'design');
  const tunableParams = schemaEntries.filter(([, spec]) => spec.role !== 'design');
  // Gene panels are set with their own control: a fixed list, or the agent's choice.
  const paramSpec = form.param ? selected?.parameterSchema?.[form.param] : null;
  const geneParams = tunableParams.filter(([, spec]) => spec.type === 'geneList');
  const variableParams = tunableParams.filter(([, spec]) => spec.type !== 'geneList').map(([name]) => name);
  // Settings the person may pin for every trial instead of the release
  // defaults (for example QC thresholds suited to their chemistry).
  const pinnableParams = tunableParams.filter(([name, spec]) => name !== form.param && name !== 'seed'
    && ['int', 'number', 'enum', 'bool'].includes(spec.type));
  // The release declares which summary metrics may rank trials; inferential
  // ones (significance counts) are never offered.
  const ruleMetrics = (selected?.selectableMetrics || [])
    .filter((m) => m.kind !== 'inferential')
    .map((m) => [m.key, m.label]);
  const createStudy = (event) => {
    event.preventDefault();
    const body = {
      name: form.name, releaseId: selected?.id, maxTrials: Number(form.maxTrials),
      ...(composedFrom
        ? (form.sourceStudyId.startsWith('ao_') ? { sourceAnalysisObjectId: form.sourceStudyId } : { sourceStudyId: form.sourceStudyId })
        : { datasetIds: form.datasetIds }),
      ...(slurmAllowed && form.executionTarget === 'slurm' ? { executionTarget: 'slurm' } : {}),
      ...(form.ruleMetric ? { selectionRule: { metric: form.ruleMetric, goal: form.ruleGoal } } : {}),
    };
    if (form.param && form.values.trim()) {
      body.variations = { [form.param]: parseValues(form.values, selected?.parameterSchema?.[form.param]) };
    }
    const fixed = {};
    for (const [name] of geneParams) {
      const choice = form.genes?.[name] || {};
      if (choice.mode === 'agent') body.variations = { ...(body.variations || {}), [name]: ['*'] };
      else if (choice.mode === 'fixed' && normalizeGeneList(choice.text)) fixed[name] = normalizeGeneList(choice.text);
    }
    for (const [name, spec] of [...designParams, ...tunableParams.filter(([n, sp]) => n !== form.param && sp.type !== 'geneList')]) {
      if (spec.type === 'sampleSheet') {
        fixed[name] = form.datasetIds.map((id) => {
          const row = form.sheet[id] || {};
          const entry = { datasetId: id, sampleName: row.sampleName || '', conditionName: row.conditionName || '' };
          if (row.donorCode) entry.donorCode = row.donorCode;
          if (row.batch) entry.batch = row.batch;
          return entry;
        });
        continue;
      }
      const raw = form.fixed[name];
      if (raw === undefined || raw === '') continue;
      if (spec.type === 'enum') fixed[name] = spec.values.find((v) => String(v) === raw) ?? raw;
      else if (['int', 'intOrNull', 'number'].includes(spec.type)) fixed[name] = Number(raw);
      else if (spec.type === 'bool') fixed[name] = raw === 'true';
      else if (spec.pattern === 'labelMap') fixed[name] = trimLabelMap(raw);
      else fixed[name] = raw;
    }
    if (Object.keys(fixed).length) body.fixedParameters = fixed;
    act('study', async () => {
      await api.createStudy(projectId, body);
      setForm((f) => ({ ...f, name: '', param: '', values: '', fixed: {}, genes: {}, sheet: {}, datasetIds: [], sourceStudyId: '', maxTrials: 4 }));
    });
  };

  const acceptedFor = (studyId) => studies.find((s) => s.id === studyId)?.acceptedRunId ?? null;
  // Open studies are what a person acts on; closed ones are history.
  const openStudies = studies.filter((s) => s.status !== 'closed');
  const closedStudies = studies.filter((s) => s.status === 'closed');
  const renderStudy = (s) => (
          <article key={s.id} className="rounded-lg border border-border bg-surface p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold text-text">{s.name} <span className="ml-1 text-xs text-textMuted">{s.status}</span></p>
              {s.status === 'open' && canWrite && <button type="button" disabled={Boolean(busy)} onClick={() => act(`close:${s.id}`, () => api.closeStudy(projectId, s.id))} className="btn btn-secondary text-sm">Close study</button>}
            </div>
            {s.status === 'open' && (s.runnable === false || (s.runnable === undefined && !approved.some((r) => r.id === s.releaseId))) && (() => {
              const current = approved.find((r) => r.key === (s.releaseKey || releaseKey(s.releaseId)));
              return (
                <div role="status" className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                  <span>
                    This study&apos;s workflow release is no longer approved (the workflow or its runtime changed), so agents cannot plan runs in it.
                    {s.acceptedRunId ? ' Its accepted result stays usable for follow-on studies; close it if you are done, or recreate it to run more trials.' : ''}
                    {!s.acceptedRunId && (current ? ' Recreate it on the current, approved release with the same settings.' : ' Approve the current release above, then recreate the study.')}
                  </span>
                  {current && canWrite && (
                    <button type="button" disabled={Boolean(busy)} className="btn btn-secondary text-xs"
                      onClick={() => act(`recreate:${s.id}`, async () => {
                        await api.createStudy(projectId, recreateStudyBody(s, current));
                        await api.closeStudy(projectId, s.id);
                      })}>
                      Recreate on current release
                    </button>
                  )}
                </div>
              );
            })()}
            {error && (errorAt === `recreate:${s.id}` || errorAt === `close:${s.id}`) && <p role="alert" className="mt-2 rounded border border-danger/30 bg-danger/10 p-2 text-xs text-danger">{error}</p>}
            {(() => {
              const schema = releases.find((r) => r.id === (s.currentReleaseId || s.releaseId))?.parameterSchema || {};
              const varied = Object.entries(s.variations);
              const fixed = Object.entries(s.fixedParameters || {}).filter(([, v]) => !Array.isArray(v));
              const target = s.executionTarget === 'slurm' ? 'Slurm' : localTargetLabel;
              const buildsOn = s.sourceStudyId ? studyName(s.sourceStudyId) : s.inputs?.[0]?.sourceJobId ? 'your saved result' : '';
              return (
                <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-textMuted">
                  <span>{varied.length ? `Agent chooses ${varied.map(([k]) => paramLabel(k, schema[k])).join(', ')}` : 'No choices left to the agent'} · up to {s.maxTrials} trial{s.maxTrials === 1 ? '' : 's'}</span>
                  <InfoTip label={`Study settings of ${s.name}`}>
                    <span className="block"><b className="text-text">Agent may vary:</b> {varied.map(([k, v]) => (v.length === 1 && v[0] === '*' ? `${paramLabel(k, schema[k])} (any value)` : `${paramLabel(k, schema[k])}: ${v.map((x) => enumLabel(k, x)).join(', ')}`)).join('; ') || 'nothing'}</span>
                    {fixed.length > 0 && <span className="block"><b className="text-text">Fixed:</b> {fixed.map(([k, v]) => (k === 'contrastId' ? `contrast ${contrasts.find((c) => c.id === v)?.name || v}` : `${paramLabel(k)} ${v}`)).join(', ')}</span>}
                    <span className="block"><b className="text-text">Budget:</b> {s.maxTrials} trials, {Math.round(s.maxCpuSeconds / 3600)} CPU-hours</span>
                    <span className="block"><b className="text-text">Runs on:</b> {target}</span>
                    {buildsOn && <span className="block"><b className="text-text">Builds on:</b> {buildsOn}</span>}
                  </InfoTip>
                </p>
              );
            })()}
          </article>
  );

  return (
    <section className="space-y-5" aria-label="Approved workflows">
      <div>
        <h3 className="flex items-center gap-2 text-lg font-bold text-text">Approved workflows and studies
          <InfoTip label="How studies limit agents">Agents can only run approved releases inside a study you define: exact inputs, the parameter options they may choose, a trial limit, and a compute budget. Results stay candidates until a person accepts one.</InfoTip>
        </h3>
      </div>
      {error && errorAt !== 'study' && !/^(recreate|close):/.test(errorAt || '') && <p role="alert" className="rounded border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</p>}
      {runtime?.status === 'differs' && <RuntimeDriftNotice runtime={runtime} />}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-text">Workflow releases <span className="font-normal text-textMuted">{shownReleases.length} of {releases.length}</span></h4>
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" aria-label="Search releases" placeholder="Search releases" value={query} onChange={(e) => setQuery(e.target.value)}
              className="w-56 rounded border border-border bg-background px-3 py-1.5 text-sm text-text" />
            <span role="group" aria-label="Show releases" className="inline-flex overflow-hidden rounded border border-border text-xs">
              {[['all', 'All'], ['approved', 'Approved'], ['pending', 'Not approved']].map(([value, text], i) => (
                <button key={value} type="button" aria-pressed={show === value} onClick={() => { showChosen.current = projectId; setShow(value); }}
                  className={`px-2 py-1.5 ${i ? 'border-l border-border' : ''} ${show === value ? 'bg-primary/10 font-bold text-primary' : 'text-textMuted'}`}>{text}</button>
              ))}
            </span>
          </div>
        </div>
        {canApprove && (() => {
          const updated = releases.filter((r) => !r.approval && r.previousApproval);
          if (!updated.length) return null;
          const reapprove = () => {
            if (!window.confirm(`Approve the updated version of ${updated.length} release${updated.length === 1 ? '' : 's'} (${updated.map((r) => r.title).join(', ')})? Read their analysis steps first if you have not.`)) return;
            act('reapprove', async () => {
              for (const r of updated) await api.approveWorkflowRelease(projectId, r.id, r.digest);
            });
          };
          return (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-text">
              <span className="flex flex-wrap items-center gap-1">{updated.length} approved release{updated.length === 1 ? '' : 's'} changed in a server update and need{updated.length === 1 ? 's' : ''} your approval again.
                <InfoTip label="Why approval is needed again">
                  <span className="block">Changed: {updated.map((r) => r.title).join(', ')}.</span>
                  <span className="block">Their analysis changed, so approvals did not carry over; each release lists what changed. Open studies move to a re-approved release when its settings and inputs are unchanged; otherwise recreate them.</span>
                </InfoTip>
              </span>
              <button type="button" disabled={Boolean(busy)} onClick={reapprove} className="btn btn-secondary text-xs">Re-approve {updated.length === 1 ? 'it' : `all ${updated.length}`}</button>
            </div>
          );
        })()}
        {shownReleases.length === 0 && <p className="text-sm text-textMuted">No release matches.</p>}
        {shownReleases.map((r) => (
          <article key={r.id} className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 font-bold text-text">{r.title} <span className="text-xs font-normal text-textMuted">v{r.version}</span>
                  <InfoTip label={`About ${r.title}`}>
                    <span className="block">Each run gets {r.resources.cpus} CPU, {Math.round(r.resources.memoryMiB / 1024)} GiB of memory and up to {r.resources.maxWallSeconds / 60} minutes.</span>
                    {r.approval?.carriedForward?.automatic && <span className="block">Your approval was kept through a server update because the analysis itself did not change.</span>}
                  </InfoTip>
                  <ExactDetails label={`Exact release of ${r.title}`} items={[{ label: 'Release digest', value: r.digest }, { label: 'Pinned files', value: r.handler.map((h) => h.path).join(', ') }, { label: 'Carried from approval', value: r.approval?.carriedForward?.automatic ? r.approval.carriedForward.fromApprovalId : '' }]} /></p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-textMuted">
                  {!r.approval && r.previousApproval && <span className="font-medium text-text">Updated since you approved v{r.previousApproval.version}{r.previousApproval.changes?.length ? `. Changed: ${r.previousApproval.changes.join('; ')}` : ''}</span>}
                  {r.readableSource && api.getWorkflowReleaseSteps && (
                    <button type="button" onClick={() => toggleSteps(r.id)} aria-expanded={Boolean(steps[r.id])} className="text-primary underline">
                      {steps[r.id] ? 'Hide the analysis steps' : 'Read the analysis steps'}
                    </button>
                  )}
                </p>
              </div>
              {r.approval ? (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-success"><ShieldCheck size={14} /> Approved for this project</span>
                  {canApprove && <button type="button" disabled={Boolean(busy)} onClick={() => act(`revoke:${r.id}`, () => api.revokeWorkflowApproval(projectId, r.approval.id))} className="btn btn-secondary text-sm text-danger">Revoke</button>}
                </div>
              ) : canApprove ? (
                <button type="button" disabled={Boolean(busy)} onClick={() => act(`approve:${r.id}`, () => api.approveWorkflowRelease(projectId, r.id, r.digest))} className="btn btn-primary text-sm">Approve this exact release</button>
              ) : <span className="text-xs text-textMuted">Not approved. Owners and admins can approve.</span>}
            </div>
            {steps[r.id] && (
              <div className="mt-3">
                <AgentRunNotebook run={{ id: r.id, runNumber: 0, title: r.title, steps: steps[r.id].steps, files: [], scriptSha256: steps[r.id].source?.sha256 }}
                  projectId={projectId} label={`Analysis steps of ${r.title}`} />
              </div>
            )}
          </article>
        ))}
      </div>

      {canWrite && approved.length > 0 && (
        <form onSubmit={createStudy} aria-label="Create a study" className="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm">
          <h4 className="font-bold text-text">New study</h4>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs font-bold text-textMuted">Study name
              <input required maxLength={200} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
            </label>
            <div className="space-y-1 text-xs font-bold text-textMuted"><span className="flex items-center gap-1"><label htmlFor="study-release">Approved release</label>
              {selected?.method?.provenance && (
                <InfoTip label="Method source">
                  <span className="block">Follows <a className="underline" href={selected.method.provenance.url} target="_blank" rel="noreferrer">{selected.method.provenance.title}</a> ({selected.method.provenance.reviewedAgainst}). {selected.method.provenance.citation}</span>
                  {selected.method.deviations?.map((d) => <span key={d} className="block">• {d}</span>)}
                </InfoTip>
              )}</span>
              <select id="study-release" value={selected?.id || ''} onChange={(e) => setForm((f) => ({ ...f, releaseId: e.target.value, param: '', fixed: {}, genes: {}, ruleMetric: '' }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                {approved.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
              </select>
            </div>
          </div>
          {composedFrom ? (
            <label className="block space-y-1 text-xs font-bold text-textMuted">Builds on
              <select value={form.sourceStudyId} onChange={(e) => setForm((f) => ({ ...f, sourceStudyId: e.target.value }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                <option value="">Choose a result…</option>
                {sourceOwn.length > 0 && (
                  <optgroup label="Your saved results">
                    {sourceOwn.map((o) => <option key={o.analysisObjectId} value={o.analysisObjectId}>{ownName(o)}</option>)}
                  </optgroup>
                )}
                {sourceStudies.length > 0 && (
                  <optgroup label="Accepted study results">
                    {sourceStudies.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </optgroup>
                )}
              </select>
              {sourceStudies.length === 0 && sourceOwn.length === 0 && <span className="block font-normal">Nothing to build on yet. Run {composedFrom.map((key) => releases.find((r) => r.key === key)?.title || key).slice(0, 2).join(' or ')} yourself, or accept a result in a study of it.</span>}
            </label>
          ) : (
          <fieldset className="space-y-1">
            <legend className="text-xs font-bold text-textMuted">Input datasets (exact versions are pinned)</legend>
            {inputDatasets.length === 0 && <p className="text-xs text-textMuted">No uploaded {inputFileTypes.includes('visium_zip') ? 'Visium bundles' : '10x HDF5 files'} in this project.</p>}
            {inputDatasets.map((d) => (
              <label key={d.id} className="flex items-center gap-2 text-sm text-text">
                <input type="checkbox" checked={form.datasetIds.includes(d.id)} onChange={() => setForm((f) => ({
                  ...f, datasetIds: f.datasetIds.includes(d.id) ? f.datasetIds.filter((x) => x !== d.id) : [...f.datasetIds, d.id],
                }))} />
                {d.originalFilename || d.id}
              </label>
            ))}
          </fieldset>
          )}
          {designParams.length > 0 && (
            <fieldset className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <legend className="text-xs font-bold text-textMuted">Study design (fixed for every trial)</legend>
              {designParams.filter(([, spec]) => spec.type === 'sampleSheet').map(([name]) => (
                <div key={name} className="space-y-1 md:col-span-2">
                  <p className="text-xs text-textMuted">Sample sheet: one row per selected dataset, in order. The first is the primary sample.</p>
                  {form.datasetIds.map((id) => {
                    const row = form.sheet[id] || {};
                    const set = (field) => (e) => setForm((f) => ({ ...f, sheet: { ...f.sheet, [id]: { ...(f.sheet[id] || {}), [field]: e.target.value } } }));
                    const label = datasets.find((d) => d.id === id)?.originalFilename || id;
                    return (
                      <div key={id} className="grid grid-cols-1 gap-2 md:grid-cols-5">
                        <span className="self-center text-xs text-text">{label}</span>
                        <input aria-label={`Sample name for ${label}`} placeholder="Sample" value={row.sampleName || ''} onChange={set('sampleName')} className="rounded border border-border bg-background px-2 py-1 text-sm" />
                        <input aria-label={`Condition for ${label}`} placeholder="Condition" value={row.conditionName || ''} onChange={set('conditionName')} className="rounded border border-border bg-background px-2 py-1 text-sm" />
                        <input aria-label={`Donor for ${label}`} placeholder="Donor (optional)" value={row.donorCode || ''} onChange={set('donorCode')} className="rounded border border-border bg-background px-2 py-1 text-sm" />
                        <input aria-label={`Batch for ${label}`} placeholder="Batch (optional)" value={row.batch || ''} onChange={set('batch')} className="rounded border border-border bg-background px-2 py-1 text-sm" />
                      </div>
                    );
                  })}
                </div>
              ))}
              {designParams.filter(([, spec]) => spec.type !== 'sampleSheet').map(([name, spec]) => {
                const columnControl = StudyColumnField({
                  name, spec, schema: selected?.parameterSchema, columns: inputColumns, fixed: form.fixed,
                  setFixed: (key, v) => setForm((f) => ({ ...f, fixed: { ...f.fixed, [key]: v } })),
                });
                const Wrapper = columnControl && spec.pattern !== 'column' && !(spec.pattern === 'labels' && columnControl.type === 'select') ? 'div' : 'label';
                return (
                <Wrapper key={name} className={`space-y-1 text-xs font-bold text-textMuted${spec.pattern === 'labelMap' && columnControl ? ' md:col-span-2' : ''}`}>{paramLabel(name, spec)}
                  {spec.type === 'contrastId' ? (() => {
                    // A contrast belongs to one saved result; when the study builds on a
                    // saved result directly, only that result's contrasts can be pinned.
                    const onInput = form.sourceStudyId.startsWith('ao_') ? contrasts.filter((c) => c.analysisObjectId === form.sourceStudyId) : contrasts;
                    const usable = onInput.filter((c) => c.status !== 'invalid' && c.testKind !== 'overall');
                    return usable.length === 0 ? (
                      <p className="text-xs font-normal text-textMuted">No usable contrast on {form.sourceStudyId ? 'this result' : 'your results'} yet. Define one on the Study design page (conditions, samples, then a contrast), then come back.</p>
                    ) : (
                      <select aria-label="Contrast" value={form.fixed[name] ?? ''} onChange={(e) => setForm((f) => ({ ...f, fixed: { ...f.fixed, [name]: e.target.value } }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                        <option value="">Choose a contrast…</option>
                        {usable.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.name === `${c.numeratorConditionName} vs ${c.denominatorConditionName}` ? '' : `${c.numeratorConditionName} vs ${c.denominatorConditionName}, `}by {c.cellTypeColumn}){c.status === 'warning' ? ' · has warnings' : ''}</option>)}
                      </select>
                    );
                  })() : spec.type === 'enum' ? (
                    <select value={form.fixed[name] ?? (spec.default === undefined ? '' : String(spec.default))} onChange={(e) => setForm((f) => ({ ...f, fixed: { ...f.fixed, [name]: e.target.value } }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                      {spec.default === undefined && <option value="">Choose…</option>}
                      {spec.values.map((v) => <option key={String(v)} value={String(v)}>{enumLabel(name, v)}</option>)}
                    </select>
                  ) : columnControl || (
                    <input value={form.fixed[name] ?? ''} maxLength={spec.maxLength || 200} placeholder={String(spec.default ?? '')} onChange={(e) => setForm((f) => ({ ...f, fixed: { ...f.fixed, [name]: e.target.value } }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
                  )}
                  {((selected?.parameterSchema?.recipe && FIGURE_SETTING_HINTS[name]) || DESIGN_HINTS[name]) && <span className="block text-xs font-normal text-textMuted">{(selected?.parameterSchema?.recipe && FIGURE_SETTING_HINTS[name]) || DESIGN_HINTS[name]}</span>}
                </Wrapper>
                );
              })}
            </fieldset>
          )}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="space-y-1 text-xs font-bold text-textMuted">Parameter the agent may vary
              <select value={form.param} onChange={(e) => setForm((f) => ({ ...f, param: e.target.value, values: '' }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                <option value="">None (every setting fixed)</option>
                {variableParams.map((name) => <option key={name} value={name}>{paramLabel(name, selected?.parameterSchema?.[name])}</option>)}
              </select>
            </label>
            {paramSpec?.type === 'enum' ? (
              <fieldset className="space-y-1 text-xs font-bold text-textMuted">
                <legend>Allowed values</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {paramSpec.values.map((v) => {
                    const chosen = parseValues(form.values, paramSpec).some((c) => String(c) === String(v));
                    const toggle = () => setForm((f) => {
                      const current = parseValues(f.values, paramSpec).map(String);
                      const next = chosen ? current.filter((c) => c !== String(v)) : [...current, String(v)];
                      return { ...f, values: paramSpec.values.map(String).filter((c) => next.includes(c)).join(', ') };
                    });
                    return (
                      <label key={String(v)} className="flex items-center gap-1.5 text-sm font-normal text-text">
                        <input type="checkbox" checked={chosen} onChange={toggle} />{enumLabel(form.param, v)}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ) : (
              <label className="space-y-1 text-xs font-bold text-textMuted">Allowed values (comma-separated)
                <input value={form.values} disabled={!form.param} onChange={(e) => setForm((f) => ({ ...f, values: e.target.value }))} placeholder="0.5, 0.8, 1.2" className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
              </label>
            )}
            {slurmAllowed && (
              <label className="space-y-1 text-xs font-bold text-textMuted">Runs on
                <select value={form.executionTarget} onChange={(e) => setForm((f) => ({ ...f, executionTarget: e.target.value }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                  <option value="local">This installation</option>
                  <option value="slurm">Slurm cluster{slurm.partition ? ` (${slurm.partition})` : ''}</option>
                </select>
              </label>
            )}
            <label className="space-y-1 text-xs font-bold text-textMuted">Recommend the trial with
              <span className="flex gap-2">
                <select aria-label="Selection goal" value={form.ruleGoal} disabled={!form.ruleMetric} onChange={(e) => setForm((f) => ({ ...f, ruleGoal: e.target.value }))} className="rounded border border-border bg-background px-2 py-2 text-sm font-normal text-text">
                  <option value="max">most</option>
                  <option value="min">fewest</option>
                </select>
                <select aria-label="Selection metric" value={form.ruleMetric} onChange={(e) => setForm((f) => ({ ...f, ruleMetric: e.target.value }))} className="w-full rounded border border-border bg-background px-2 py-2 text-sm font-normal text-text">
                  <option value="">No rule</option>
                  {ruleMetrics.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </span>
            </label>
            <label className="space-y-1 text-xs font-bold text-textMuted">Max trials
              <input type="number" min={1} max={100} value={form.maxTrials} onChange={(e) => setForm((f) => ({ ...f, maxTrials: e.target.value }))} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
            </label>
          </div>
          {geneParams.map(([name]) => {
            const choice = form.genes?.[name] || { mode: '', text: '' };
            const setChoice = (patch) => setForm((f) => ({ ...f, genes: { ...f.genes, [name]: { ...choice, ...patch } } }));
            return (
              <div key={name} className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <label className="space-y-1 text-xs font-bold text-textMuted">Genes in dot plot, heatmap and feature figures
                  <select value={choice.mode} onChange={(e) => setChoice({ mode: e.target.value })} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                    <option value="">Top variable genes (default)</option>
                    <option value="fixed">These genes, for every trial</option>
                    <option value="agent">The agent chooses (up to 12 per trial)</option>
                  </select>
                </label>
                {choice.mode === 'fixed' && (
                  <label className="space-y-1 text-xs font-bold text-textMuted md:col-span-2">Gene symbols (up to 12)
                    <input value={choice.text} onChange={(e) => setChoice({ text: e.target.value })} placeholder="CD3E, MS4A1, CD14, NKG7" className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
                  </label>
                )}
                {choice.mode === 'agent' && (
                  <p className="self-end pb-2 text-xs text-textMuted md:col-span-2">Each trial records the genes the agent picked, so you can see why it chose them.</p>
                )}
              </div>
            );
          })}
          {pinnableParams.length > 0 && (
            <details className="group rounded border border-border">
              <summary className="cursor-pointer px-3 py-2 text-xs font-bold text-textMuted">Fixed settings for every trial <span className="font-normal">(release defaults unless you change them)</span></summary>
              <div className="grid grid-cols-1 gap-3 border-t border-border p-3 md:grid-cols-3">
                {pinnableParams.map(([name, spec]) => {
                  const value = form.fixed[name] ?? '';
                  const set = (e) => setForm((f) => ({ ...f, fixed: { ...f.fixed, [name]: e.target.value } }));
                  return (
                    <label key={name} className="space-y-1 text-xs font-bold text-textMuted">{paramLabel(name, spec)}
                      {spec.type === 'enum' || spec.type === 'bool' ? (
                        <select value={value} onChange={set} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                          <option value="">Default ({enumLabel(name, spec.default)})</option>
                          {(spec.type === 'bool' ? [true, false] : spec.values).map((v) => <option key={String(v)} value={String(v)}>{enumLabel(name, v)}</option>)}
                        </select>
                      ) : (
                        <input type="number" min={spec.min} max={spec.max} step={spec.type === 'int' ? 1 : 'any'} value={value} placeholder={String(spec.default ?? '')} onChange={set} className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
                      )}
                    </label>
                  );
                })}
              </div>
            </details>
          )}
          <p className="text-xs text-textMuted">The agent cannot change the inputs, the method, the fixed settings, or the study.</p>
          <button type="submit" disabled={Boolean(busy) || !form.name.trim() || (composedFrom ? !form.sourceStudyId : form.datasetIds.length === 0)} className="btn btn-primary text-sm">
            {busy === 'study' ? <Loader2 size={16} className="animate-spin" /> : null} Create study
          </button>
          {error && errorAt === 'study' && <p role="alert" className="rounded border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</p>}
        </form>
      )}

      <div className="space-y-2">
        <h4 className="text-sm font-bold text-text">Studies</h4>
        {studies.length === 0 && <p className="text-sm text-textMuted">No studies yet.</p>}
        {openStudies.map(renderStudy)}
        {closedStudies.length > 0 && (
          <details className="rounded-lg border border-border bg-surface/50 px-4 py-2 text-sm">
            <summary className="cursor-pointer text-textMuted">Closed studies ({closedStudies.length})</summary>
            <div className="mt-2 space-y-2">{closedStudies.map(renderStudy)}</div>
          </details>
        )}
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-bold text-text">Agent runs</h4>
        {runs.length === 0 ? <p className="text-sm text-textMuted">No agent runs yet.</p> : groupByStudy(runs).map(([studyId, studyRuns]) => {
          const study = studies.find((x) => x.id === studyId);
          const rule = study?.selectionRule || null;
          // The figure (recipe) leads, whatever order the trials chose things in.
          const choiceKeys = [...new Set(studyRuns.flatMap((r) => Object.keys(r.choices || {})))]
            .sort((a, b) => (b === 'recipe') - (a === 'recipe'));
          const metrics = metricColumns(studyRuns).filter((k) => !choiceKeys.includes(SUMMARY_ECHOES[k]));
          if (rule && !metrics.includes(rule.metric)) metrics.unshift(rule.metric);
          const recommended = pickByRule(rule, studyRuns);
          return (
            <article key={studyId} className="overflow-x-auto rounded-lg border border-border bg-surface p-4 text-sm">
              <p className="mb-2 font-bold text-text">{studyRuns[0].studyName} <span className="ml-1 text-xs font-normal text-textMuted">{study?.status === 'closed' ? 'closed · ' : ''}{studyRuns.length} trial{studyRuns.length === 1 ? '' : 's'}{rule ? ` · rule: ${rule.goal === 'min' ? 'fewest' : 'most'} ${(METRIC_LABELS[rule.metric] || rule.metric).toLowerCase()}` : ''}</span></p>
              <table className="w-full min-w-[480px] text-left text-xs" aria-label={`Trials for ${studyRuns[0].studyName}`}>
                <thead className="text-textMuted">
                  <tr>
                    <th className="py-1 pr-3">Trial</th>
                    {choiceKeys.map((k) => <th key={k} className="py-1 pr-3">{paramLabel(k, releases.find((r) => r.id === (study?.currentReleaseId || study?.releaseId))?.parameterSchema?.[k])}</th>)}
                    {metrics.map((k) => <th key={k} className="py-1 pr-3">{METRIC_LABELS[k] || k}</th>)}
                    <th className="py-1 pr-3">Agent</th>
                    <th className="py-1 pr-3">State</th>
                    <th className="py-1" />
                  </tr>
                </thead>
                <tbody>
                  {studyRuns.map((r) => (
                    <React.Fragment key={r.id}>
                    <tr className={`border-t border-border ${r.acceptance === 'accepted' ? 'bg-success/5' : ''}`}>
                      <td className="py-2 pr-3 font-bold text-text">{r.trialNumber}<span className="ml-1 font-normal text-textMuted">{r.executionTarget === 'slurm' ? 'Slurm' : 'local'}</span></td>
                      {choiceKeys.map((k) => <td key={k} className="py-2 pr-3 text-text">{r.choices?.[k] === undefined ? 'default' : enumLabel(k, r.choices[k]).split(',').join(', ')}</td>)}
                      {metrics.map((k) => <td key={k} className="py-2 pr-3 text-text">{formatMetric(r.summary?.[k])}</td>)}
                      <td className="py-2 pr-3 text-textMuted">{r.agent.displayName}</td>
                      {/* Acceptance is the decision a reviewer cares about, so it replaces "candidate ready". */}
                      <td className="py-2 pr-3">{r.acceptance === 'accepted'
                        ? <span className="inline-flex items-center gap-1 rounded border border-success/30 bg-success/10 px-2 py-0.5 text-xs font-bold text-success"><CheckCircle2 size={12} /> Accepted</span>
                        : <span className={`whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium ${STATE_TONE[r.state] || STATE_TONE.queued}`}>{r.state.replace('_', ' ')}</span>}
                        {r.state === 'running' && r.startedAt && <span className="ml-2 text-xs text-textMuted">for {runningFor(r.startedAt)}</span>}
                        {r.state === 'failed' && r.failure?.message && <p className="mt-1 max-w-xs text-xs text-textMuted">{r.failure.message}</p>}
                        {r.state === 'candidate_ready' && r.coverage && (
                          <p className={`mt-1 max-w-xs text-xs ${r.coverage.low ? 'font-medium text-warning' : 'text-textMuted'}`} title={r.warnings?.[0] || undefined}>
                            {r.technicalValidation === 'passed_with_warnings' ? 'Passed with warnings: ' : ''}{r.coverage.text}
                          </p>
                        )}</td>
                      <td className="space-x-2 whitespace-nowrap py-2 text-right">
                        {recommended === r.id && <span className="rounded border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Best by rule</span>}
                        {r.state === 'candidate_ready' && FIGURE_RELEASES.has(r.release?.key) && (
                          <button type="button" aria-expanded={openFigure === r.id} onClick={() => setOpenFigure((id) => (id === r.id ? null : r.id))} className="btn btn-secondary text-xs">{openFigure === r.id ? 'Hide figure' : 'View figure'}</button>
                        )}
                        {r.state === 'candidate_ready' && TABLE_RELEASES.has(r.release?.key) && api.agentRunTable && (
                          <button type="button" aria-expanded={openFigure === `table:${r.id}`} onClick={() => setOpenFigure((id) => (id === `table:${r.id}` ? null : `table:${r.id}`))} className="btn btn-secondary text-xs">{openFigure === `table:${r.id}` ? 'Hide table' : r.release.key === 'seurat-markers' ? 'View markers' : 'View table'}</button>
                        )}
                        {r.resultAnalysisObjectId && onOpenResult && (
                          <button type="button" onClick={() => onOpenResult(r.resultAnalysisObjectId, resultView(r))} className="btn btn-secondary text-xs">Open in workspace</button>
                        )}
                        {r.state === 'candidate_ready' && r.acceptance !== 'accepted' && canWrite && (
                          <button type="button" disabled={Boolean(busy)} onClick={() => {
                            if (!r.coverage?.low) {
                              act(`accept:${r.id}`, () => api.acceptAgentRun(projectId, r.id, acceptedFor(r.studyId)));
                              return;
                            }
                            // Accepting a mostly skipped result is allowed, on purpose and with a reason on record.
                            const reason = window.prompt(`Only ${r.coverage.text} in this result; the rest were skipped. Why accept it anyway? (kept with the decision)`);
                            if (!reason || !reason.trim()) return;
                            act(`accept:${r.id}`, () => api.acceptAgentRun(projectId, r.id, acceptedFor(r.studyId), { acknowledgeCoverage: true, note: reason.trim() }));
                          }} className="btn btn-primary text-xs">Accept this result</button>
                        )}
                      </td>
                    </tr>
                    {openFigure === `table:${r.id}` && (
                      <tr>
                        <td colSpan={99} className="pb-3">
                          <AgentRunTable api={api} projectId={projectId} runId={r.id} />
                        </td>
                      </tr>
                    )}
                    {openFigure === r.id && (
                      <tr>
                        <td colSpan={99} className="pb-3">
                          <img src={apiUrl(`/api/projects/${encodeURIComponent(projectId)}/agent-runs/${encodeURIComponent(r.id)}/figure.png`)} alt={`Figure from trial ${r.trialNumber}`} className="max-h-[520px] max-w-full rounded border border-border bg-white" />
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
              {(() => {
                const notes = studyNotes(notebookCells, studyRuns);
                if (!notes.length) return null;
                return (
                  <details className="mt-3 rounded border border-border bg-background">
                    <summary className="cursor-pointer px-3 py-2 text-xs font-bold text-textMuted">Agent notes on these trials ({notes.length})</summary>
                    <div className="space-y-3 border-t border-border p-3">
                      {notes.slice(-5).map((note) => (
                        <div key={note.id} className="text-xs text-text">
                          <p className="mb-1 text-textMuted">{note.agent?.displayName || 'Agent'} · {note.tabLabel || note.tab} · {formatDateTime(note.createdAt)} · AI-written</p>
                          <div className="prose prose-sm max-w-none text-text"><AgentMarkdown>{note.markdown}</AgentMarkdown></div>
                        </div>
                      ))}
                    </div>
                  </details>
                );
              })()}
            </article>
          );
        })}
      </div>
    </section>
  );
}
