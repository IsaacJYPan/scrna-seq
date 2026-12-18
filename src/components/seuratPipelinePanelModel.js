
// Visium ZIPs are inspected when uploaded, so they must reach `valid`. 10x HDF5
// contents are validated by the R worker when the run starts; the server
// leaves them `pending` and admits them unless they were marked invalid (see
// backend/seuratPipeline.js). Gate the UI on the same rule.
export function datasetReadyForWorkflow(dataset) {
  if (dataset?.uploadStatus !== 'uploaded') return false;
  if (dataset?.fileType === 'visium_zip') return dataset?.validationStatus === 'valid';
  return dataset?.validationStatus !== 'invalid';
}

export function datasetResearchStatus(dataset) {
  if (dataset?.validationStatus === 'invalid') return 'Not a readable file of this type';
  if (dataset?.uploadStatus === 'failed') return 'Needs attention';
  if (dataset?.uploadStatus === 'uploaded' && dataset?.validationStatus === 'valid') return 'Ready for analysis';
  if (datasetReadyForWorkflow(dataset)) return 'Ready for analysis';
  if (dataset?.uploadStatus === 'uploaded') return 'Checking data';
  return 'Preparing data';
}

const STAGE_LABELS = { qc: 'Quality control', normalize: 'Normalization', pca: 'PCA', cluster: 'Clustering', umap: 'UMAP' };

const SUMMARY_LABELS = {
  completedStage: 'Completed stage',
  percentMtAvailable: 'Mitochondrial genes found',
  nCells: 'Cells',
  nFeatures: 'Genes',
  preFilterCells: 'Cells before QC',
  postFilterCells: 'Cells after QC',
  nSamples: 'Samples',
  nConditions: 'Conditions',
  cells: 'Cells',
  features: 'Genes',
  reductions: 'Reductions',
  nVariableFeatures: 'Variable genes',
};
const SPATIAL_LABELS = { nCells: 'Spots', cells: 'Spots', preFilterCells: 'Spots before QC', postFilterCells: 'Spots after QC' };
// Run summaries can contain nested diagnostics objects; show only readable
// scalar values (or short lists of scalars) with researcher-facing labels.
export function summaryDisplayEntries(summary, spatial = false) {
  if (!summary || typeof summary !== 'object') return [];
  const scalar = value => ['string', 'number', 'boolean'].includes(typeof value);
  return Object.entries(summary).flatMap(([key, value]) => {
    let text = null;
    if (typeof value === 'boolean') text = value ? 'Yes' : 'No';
    else if (key === 'completedStage') text = STAGE_LABELS[value] || String(value);
    else if (scalar(value)) text = typeof value === 'number' ? value.toLocaleString() : String(value);
    else if (Array.isArray(value) && value.length && value.every(scalar)) text = value.join(', ');
    if (text === null) return [];
    const label = (spatial && SPATIAL_LABELS[key]) || SUMMARY_LABELS[key] || key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
    return [[key, label, text]];
  });
}

// QC that removes most cells is often fine for one dataset and a sign of
// thresholds that do not fit another; either way it needs a look before the
// result is interpreted.
const QC_LOSS_WARNING_FRACTION = 0.5;
export function qcLossWarning(summary, spatial = false, nextStep = 'Check them with Preview QC first, and change them if needed, before reading much into the result.') {
  const before = summary?.preFilterCells;
  const after = summary?.postFilterCells;
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0 || after > before) return null;
  const removed = (before - after) / before;
  if (removed < QC_LOSS_WARNING_FRACTION) return null;
  const unit = spatial ? 'spots' : 'cells';
  // Never round up to 100% while some remain, or down to 0% when all go.
  const percent = after > 0 ? Math.min(99, Math.round(removed * 100)) : 100;
  const share = after > 0 && removed * 100 > 99 ? 'over 99%' : `${percent}%`;
  return `Quality control removed ${share} of ${unit} (kept ${after.toLocaleString()} of ${before.toLocaleString()}). ` +
    `The QC thresholds may not suit this dataset. ${nextStep}`;
}

export const CLASSIC_VISIUM_REQUIRED_FILES = [
  'filtered_feature_bc_matrix.h5',
  'spatial/tissue_positions.csv or spatial/tissue_positions_list.csv',
  'spatial/scalefactors_json.json',
  'spatial/tissue_lowres_image.png',
];

export const MAX_MULTI_SAMPLE_INPUTS = 48;
const SAFE_MULTI_SAMPLE_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/;

export function isValidMultiSampleLabel(value, { optional = false } = {}) {
  const normalized = String(value || '').trim().replace(/\s+/g, ' ');
  if (!normalized) return optional;
  return normalized.length <= 80 && SAFE_MULTI_SAMPLE_LABEL_PATTERN.test(normalized);
}

export function datasetValidationMessages(dataset) {
  const value = dataset?.validationErrors;
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string').slice(0, 4);
  if (value && typeof value === 'object' && Array.isArray(value.errors)) {
    return value.errors.filter((item) => typeof item === 'string').slice(0, 4);
  }
  return [];
}

// Visium section names: up to 40 characters, as the spatial job accepts.
export const MAX_SPATIAL_SECTIONS = 8;
export function defaultSectionName(dataset) {
  const raw = String(dataset?.originalFilename || dataset?.name || 'section')
    .replace(/\.zip$/i, '')
    .replace(/[^A-Za-z0-9 ._-]+/g, '_')
    .trim()
    .slice(0, 40);
  return /^[A-Za-z0-9]/.test(raw) ? raw : `section_${raw}`.slice(0, 40);
}
export function spatialSectionsValid(sections) {
  return sections.length >= 2 && sections.length <= MAX_SPATIAL_SECTIONS
    && sections.every(section => /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(String(section.sampleName || '').trim()))
    && new Set(sections.map(section => String(section.sampleName).trim().toLowerCase())).size === sections.length;
}

// What is left to fill in before a multi-sample run can start, or null.
export function multiSampleNextStep(rows, { max }) {
  if (rows.length < 2) return 'Add at least one more sample file.';
  if (rows.length > max) return `Remove samples: a run takes at most ${max}.`;
  const badName = rows.find(row => !isValidMultiSampleLabel(row.sampleName));
  if (badName) return 'Sample names must be 1-80 characters: letters, numbers, spaces, periods, underscores or hyphens.';
  const names = rows.map(row => String(row.sampleName || '').trim().toLocaleLowerCase('en-US'));
  if (new Set(names).size !== names.length) return 'Give each sample a different name.';
  const badLabel = rows.find(row => String(row.conditionName || '').trim() && !isValidMultiSampleLabel(row.conditionName))
    || rows.find(row => !isValidMultiSampleLabel(row.donorCode, { optional: true }) || !isValidMultiSampleLabel(row.batch, { optional: true }));
  if (badLabel) return 'Conditions, donors and batches must be 1-80 characters: letters, numbers, spaces, periods, underscores or hyphens.';
  const unassigned = rows.filter(row => !String(row.conditionName || '').trim());
  if (unassigned.length) {
    const shown = unassigned.slice(0, 3).map(row => row.sampleName).join(', ');
    return `Next: choose a condition for ${shown}${unassigned.length > 3 ? ` and ${unassigned.length - 3} more` : ''}.`;
  }
  const conditions = new Set(rows.map(row => String(row.conditionName).trim().toLocaleLowerCase('en-US')));
  if (conditions.size < 2) return 'Assign at least two different conditions.';
  return null;
}

// Cell Ranger and GEO names carry the accession and matrix type around the
// sample's own name (GSM4475049_C52_filtered_feature_bc_matrix.h5 → C52).
export function defaultSampleName(dataset) {
  const raw = String(dataset?.originalFilename || dataset?.name || 'sample')
    .replace(/\.h5$/i, '')
    .replace(/^GSM\d+[_-]/i, '')
    .replace(/^(?:filtered|raw)_(?:feature|gene)_bc_matri(?:x|ces)$/i, 'sample')
    .replace(/[_.-](?:filtered|raw)_(?:feature|gene)_bc_matri(?:x|ces)(?:_h5)?$/i, '')
    .replace(/[^A-Za-z0-9 ._-]+/g, '_')
    .trim()
    .slice(0, 80);
  return /^[A-Za-z0-9]/.test(raw) ? raw : `sample_${raw}`.slice(0, 80);
}

// Removed API constant
// ── Load Object Modal ──────────────────────────────────────────────

export function safeMessage(value) {
  return String(value || '')
    .replace(/[A-Za-z]:[\\/][^\s'")]+/g, '[redacted path]')
    .replace(/\/__private_vault__\/[^\s'")]+/g, '[redacted path]')
    .replace(/\bvault\/[^\s'")]+/gi, '[redacted storage]')
    .replace(/\bstorage_?(uri|key)\b/gi, '[redacted storage field]')
    .replace(/\bclaim_?token\b/gi, '[redacted worker field]')
    .replace(/\bstate_?key\b/gi, '[redacted state field]')
    .replace(/\buser-\d+:obj-[A-Za-z0-9_-]+/g, '[redacted state]');
}

export function isSupportedTenxH5File(file) {
  return !!file?.name && /\.h5$/i.test(file.name);
}

export function isSupportedClassicVisiumZipFile(file) {
  return !!file?.name && /\.zip$/i.test(file.name);
}

export const DEFAULT_SEURAT_PIPELINE_PARAMS = Object.freeze({
  minCells: 3,
  minFeatures: 200,
  applyQcFilter: true,
  minFeaturesFilter: 200,
  maxFeaturesFilter: 6000,
  maxPercentMt: 20,
  normalizationMethod: 'LogNormalize',
  scaleFactor: 10000,
  variableFeatures: 2000,
  pcaDims: 50,
  clusterDims: 15,
  clusterResolution: 0.8,
  umapDims: 15,
  umapComponents: 2,
  umapNeighbors: 30,
  umapMinDist: 0.3,
  seed: null,
});

// Visium spots hold several cells, so they carry far more genes than one
// cell; a single-cell upper gene cap would drop most of the tissue. Tissue
// spots also run higher in mitochondrial RNA than dissociated cells.
const DEFAULT_SPATIAL_PIPELINE_PARAMS = Object.freeze({
  ...DEFAULT_SEURAT_PIPELINE_PARAMS,
  maxFeaturesFilter: 50000,
  maxPercentMt: 25,
});

export function pipelineDefaults(spatial) {
  return spatial ? DEFAULT_SPATIAL_PIPELINE_PARAMS : DEFAULT_SEURAT_PIPELINE_PARAMS;
}

export function pipelineDefaultsSummary(spatial) {
  return spatial
    ? 'Standard defaults for tissue spots: keep spots with at least 200 genes and under 25% mitochondrial RNA, 2,000 variable genes, resolution 0.8.'
    : 'Defaults: keep cells with 200–6,000 genes and under 20% mitochondrial RNA, 2,000 variable genes, resolution 0.8. Check the Quality control plots and tighten these if your tissue needs it.';
}

export const SEURAT_NUMERIC_CONTROLS = Object.freeze([
  { key: 'minCells', label: 'Min cells', min: 0, max: 10000, step: 1 },
  { key: 'minFeatures', label: 'Min features', min: 0, max: 100000, step: 1 },
  { key: 'minFeaturesFilter', label: 'QC min features', min: 0, max: 100000, step: 1 },
  { key: 'maxFeaturesFilter', label: 'QC max features', min: 1, max: 1000000, step: 1 },
  { key: 'maxPercentMt', label: 'Max percent MT', min: 0, max: 100, step: 0.1 },
  { key: 'scaleFactor', label: 'Scale factor', min: 1, max: 10000000, step: 1 },
  { key: 'variableFeatures', label: 'Variable genes', min: 50, max: 10000, step: 1 },
  { key: 'pcaDims', label: 'PCA dims', min: 2, max: 100, step: 1 },
  { key: 'clusterDims', label: 'Cluster dims', min: 2, max: 100, step: 1 },
  { key: 'clusterResolution', label: 'Cluster resolution', min: 0.01, max: 10, step: 0.01 },
  { key: 'umapDims', label: 'UMAP dims', min: 2, max: 100, step: 1 },
  { key: 'umapNeighbors', label: 'UMAP neighbors', min: 2, max: 200, step: 1 },
  { key: 'umapMinDist', label: 'UMAP min dist', min: 0, max: 1, step: 0.01 },
]);

// Settings the run would reject, as { key: message }. QC thresholds count
// only while the QC filter is on, and the scale factor only with LogNormalize,
// matching which fields the settings form shows.
export function pipelineSettingProblems(params, controls = SEURAT_NUMERIC_CONTROLS) {
  const problems = {};
  for (const control of controls) {
    if (!params?.applyQcFilter && ['minFeaturesFilter', 'maxFeaturesFilter', 'maxPercentMt'].includes(control.key)) continue;
    if (control.key === 'scaleFactor' && params?.normalizationMethod && params.normalizationMethod !== 'LogNormalize') continue;
    const raw = params?.[control.key];
    const range = `Use a number from ${control.min.toLocaleString('en-US')} to ${control.max.toLocaleString('en-US')}.`;
    if (raw === '' || raw === null || raw === undefined) { problems[control.key] = `Enter a number (digits only). ${range}`; continue; }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < control.min || value > control.max) { problems[control.key] = range; continue; }
    if (control.step === 1 && !Number.isInteger(value)) problems[control.key] = 'Use a whole number.';
  }
  if (params?.applyQcFilter && !problems.minFeaturesFilter && !problems.maxFeaturesFilter
    && Number(params.maxFeaturesFilter) <= Number(params.minFeaturesFilter)) {
    const min = Number(params.minFeaturesFilter).toLocaleString('en-US');
    const max = Number(params.maxFeaturesFilter).toLocaleString('en-US');
    problems.maxFeaturesFilter = `Must be larger than Min detected genes (${min}).`;
    problems.minFeaturesFilter = `Must be smaller than Max detected genes (${max}).`;
  }
  // Clustering and UMAP read the first N principal components, so N cannot
  // exceed the number PCA calculates.
  if (!problems.pcaDims) for (const key of ['clusterDims', 'umapDims']) {
    if (!problems[key] && Number(params?.[key]) > Number(params.pcaDims)) problems[key] = `Use at most ${Number(params.pcaDims)}, the number of principal components.`;
  }
  const seed = params?.seed;
  if (seed !== null && seed !== undefined && seed !== '' && !(/^\d+$/.test(String(seed).trim()) && Number(seed) <= 2147483647)) {
    problems.seed = 'Use a whole number, or leave it empty for 42.';
  }
  return problems;
}

function datasetDisplayName(dataset) {
  return dataset?.originalFilename || dataset?.name || dataset?.id || 'Dataset';
}

export function rawDatasetObjectName(dataset) {
  const base = datasetDisplayName(dataset).replace(/\.[^.]+$/, '');
  return `${base} raw input`;
}


export function scrubEmptyParams(params) {
  const out = {};
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== '') out[key] = value !== null && (key === 'seed' || key === 'umapComponents' || SEURAT_NUMERIC_CONTROLS.some(control => control.key === key))
      ? Number(value) : value;
  }
  return out;
}

// A multi-sample run is described by its samples, not by the first file,
// which the job records only as an internal anchor.
export function runInputLabel({ job, multiSampleMode, multiSampleRows = [], activeDataset }) {
  const recorded = Array.isArray(job?.parameters?.samples) ? job.parameters.samples : null;
  const samples = recorded || (multiSampleMode ? multiSampleRows : []);
  if (samples.length >= 2 || (multiSampleMode && samples.length)) {
    const conditions = new Set(samples
      .map(sample => String(sample?.conditionName || '').trim().toLocaleLowerCase('en-US'))
      .filter(Boolean));
    // Spatial runs take several tissue sections, not biological samples.
    const unit = job?.jobType === 'spatial.seurat.v1' ? 'section' : 'sample';
    const sampleText = `${samples.length} ${unit}${samples.length === 1 ? '' : 's'}`;
    const conditionText = conditions.size ? ` across ${conditions.size} ${conditions.size === 1 ? 'condition' : 'conditions'}` : '';
    return { label: 'Input', value: `${sampleText}${conditionText}` };
  }
  return { label: 'Dataset', value: activeDataset?.originalFilename || activeDataset?.displayName || 'Selected dataset' };
}
