// Convert R responses into public result summaries with field and size limits.

const crypto = require('crypto');
const { MAX_CELLCHAT_RESULT_ROWS } = require('../cellChatInference');
const { CONDITION_MODEL_FORMULAS } = require('../conditionModel');

function sanitizeRuntimeField(value, maxLen = 64) {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    return null;
  }
  const cleaned = String(value)
    .replace(/[^A-Za-z0-9 ._:+-]/g, '')
    .trim()
    .slice(0, maxLen);
  return cleaned === '' ? null : cleaned;
}

function sanitizeCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.floor(value);
  if (n < 0 || n > 1e12) return null;
  return n;
}

// Cell metadata columns of a saved analysis (names, kinds and, for columns
// with few values, the values), so a study form can offer them as choices.
const COLUMN_NAME = /^[A-Za-z][A-Za-z0-9._]{0,63}$/;
// The label grammar of the method library (trustedMethods.js LABEL).
const CELL_LEVEL = /^[A-Za-z0-9][A-Za-z0-9 ._+()/-]{0,79}$/;
function sanitizeCellMetadata(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const column of value.slice(0, 80)) {
    if (!column || typeof column !== 'object' || typeof column.name !== 'string' || !COLUMN_NAME.test(column.name)) continue;
    if (column.kind === 'numeric') { out.push({ name: column.name, kind: 'numeric' }); continue; }
    if (column.kind !== 'categorical') continue;
    const levels = [];
    for (const level of Array.isArray(column.levels) ? column.levels.slice(0, 60) : []) {
      // A value is offered only as it is; one with other characters is left
      // out rather than offered in a changed form that would match nothing.
      if (typeof level === 'string' && CELL_LEVEL.test(level)) levels.push(level);
    }
    const nLevels = sanitizeCount(column.n_levels);
    out.push({ name: column.name, kind: 'categorical', nLevels: nLevels ?? levels.length, levels });
  }
  return out;
}

function sanitizeNameList(value, maxItems = 64, maxLen = 64) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const v of value) {
    const s = sanitizeRuntimeField(v, maxLen);
    if (s) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeInspectionSummary(body) {
  const b = body && typeof body === 'object' ? body : {};
  const summary = { exists: b.exists === true };
  if (!summary.exists) return summary;

  const cls = sanitizeRuntimeField(b.class);
  if (cls) summary.class = cls;

  const nCells = sanitizeCount(b.n_cells);
  if (nCells !== null) summary.nCells = nCells;
  const nFeatures = sanitizeCount(b.n_features);
  if (nFeatures !== null) summary.nFeatures = nFeatures;

  const assays = sanitizeNameList(b.assays);
  if (assays.length) summary.assays = assays;
  const reductions = sanitizeNameList(b.reductions);
  if (reductions.length) summary.reductions = reductions;

  const nMeta = sanitizeCount(b.n_meta_fields);
  if (nMeta !== null) summary.nMetaFields = nMeta;
  const metaFields = sanitizeNameList(b.meta_fields);
  if (metaFields.length) summary.metaFields = metaFields;

  const sv = sanitizeRuntimeField(b.seurat_version);
  if (sv) summary.seuratVersion = sv;
  const rv = sanitizeRuntimeField(b.r_version);
  if (rv) summary.rVersion = rv;

  return summary;
}

function sanitizeChecksum(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(s) ? s : null;
}

// What a saved version changed compared with the one it continues from. An
// empty object means nothing changed; null means it was not recorded.
function sanitizeVersionChanges(value) {
  // R writes an empty named list as [].
  if (Array.isArray(value) && value.length === 0) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of ['cells', 'genes', 'clusters']) {
    const from = sanitizeCount(value[key]?.from);
    const to = sanitizeCount(value[key]?.to);
    if (from !== null && to !== null) out[key] = { from, to };
  }
  for (const [key, name] of [['normalization', 'normalization'], ['variable_genes', 'variableGenes'], ['grouping', 'grouping']]) {
    if (value[key] === true) out[name] = true;
  }
  for (const part of ['labels', 'maps']) {
    for (const [kind, name] of [['added', 'Added'], ['changed', 'Changed'], ['removed', 'Removed']]) {
      const names = sanitizeNameList(value[`${part}_${kind}`], 20);
      if (names.length) out[`${part}${name}`] = names;
    }
  }
  return out;
}

function sanitizePipelineSummary(body) {
  const b = body && typeof body === 'object' ? body : {};
  const s = b.summary && typeof b.summary === 'object' ? b.summary : {};
  const out = {};

  const nCells = sanitizeCount(s.n_cells);
  if(['qc','normalize','pca','cluster','umap'].includes(s.completed_stage)) out.completedStage=s.completed_stage;
  if(s.diagnostics && typeof s.diagnostics==='object') {
    const diagnostics={};
    for(const phase of ['qc_before','qc_after']) {
      diagnostics[phase]={};
      for(const metric of ['nCount_RNA','nFeature_RNA','percent.mt']) {
        const q=s.diagnostics[phase]?.[metric];if(!q)continue;
        diagnostics[phase][metric] = Object.fromEntries(
          ['min', 'q25', 'median', 'q75', 'max']
            .filter(k => typeof q[k] === 'number' && Number.isFinite(q[k]))
            .map(k => [k, q[k]])
        );
      }
    }
    diagnostics.pcaVariance=(s.diagnostics.pca_variance||[]).slice(0,100).filter(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1);
    diagnostics.pcaVarianceBasis='fraction_among_stored_PCs';
    diagnostics.sampleQc = (s.diagnostics.sample_qc || [])
      .slice(0, 48)
      .map(row => ({
        sample: sanitizeRuntimeField(row.sample, 80),
        condition: sanitizeRuntimeField(row.condition, 80),
        cells: sanitizeCount(row.cells),
        ...Object.fromEntries(
          ['counts', 'genes', 'mitochondrial'].map(metric => [
            metric,
            Object.fromEntries(
              ['min', 'q25', 'median', 'q75', 'max']
                .filter(k => Number.isFinite(row[metric]?.[k]))
                .map(k => [k, row[metric][k]])
            )
          ])
        )
      }));
    diagnostics.clusterSizes = Object.fromEntries(
      Object.entries(s.diagnostics.cluster_sizes || {})
        .filter(([k, v]) => /^[A-Za-z0-9._-]{1,64}$/.test(k) && Number.isSafeInteger(v) && v >= 0)
        .slice(0, 256)
    );
    diagnostics.checks = Object.fromEntries(
      [
        'contains_nonfinite_counts',
        'negative_counts',
        'integer_counts',
        'doublets_assessed',
        'ambient_rna_assessed',
        'batch_effects_assessed'
      ]
        .filter(k => typeof s.diagnostics.checks?.[k] === 'boolean')
        .map(k => [k, s.diagnostics.checks[k]])
    );
    out.diagnostics=diagnostics;
  }
  if (nCells !== null) out.nCells = nCells;
  const nFeatures = sanitizeCount(s.n_features);
  if (nFeatures !== null) out.nFeatures = nFeatures;
  const preFilterCells = sanitizeCount(s.pre_filter_cells);
  if (preFilterCells !== null) out.preFilterCells = preFilterCells;
  const postFilterCells = sanitizeCount(s.post_filter_cells);
  if (postFilterCells !== null) out.postFilterCells = postFilterCells;
  if (typeof s.percent_mt_available === 'boolean') out.percentMtAvailable = s.percent_mt_available;
  const nVar = sanitizeCount(s.n_variable_features);
  if (nVar !== null) out.nVariableFeatures = nVar;
  const nPcs = sanitizeCount(s.n_pcs);
  if (nPcs !== null) out.nPcs = nPcs;
  const nClusters = sanitizeCount(s.n_clusters);
  if (nClusters !== null) out.nClusters = nClusters;
  const nSamples = sanitizeCount(s.n_samples);
  if (nSamples !== null) out.nSamples = nSamples;
  const conditions = sanitizeNameList(s.conditions, 48, 80);
  if (conditions.length) out.conditions = conditions;
  if (Array.isArray(s.samples_per_condition)) {
    const counts = [];
    for (const row of s.samples_per_condition) {
      if (!row || typeof row !== 'object') continue;
      const condition = sanitizeRuntimeField(row.condition, 80);
      const n = sanitizeCount(row.n);
      if (condition && n !== null) counts.push({ condition, n });
      if (counts.length >= 48) break;
    }
    if (counts.length) out.samplesPerCondition = counts;
  }

  const changes = sanitizeVersionChanges(s.changes);
  if (changes) out.changes = changes;
  const reductions = sanitizeNameList(s.reductions);
  if (reductions.length) out.reductions = reductions;
  const cellMetadata = sanitizeCellMetadata(s.cell_metadata);
  if (cellMetadata.length) out.cellMetadata = cellMetadata;
  const integration = s.integration && typeof s.integration === 'object' ? s.integration : null;
  if (integration && ['none', 'cca', 'rpca', 'harmony'].includes(integration.method)) {
    out.integration = { method: integration.method };
    if (['sample', 'donor', 'batch'].includes(integration.batch)) out.integration.batch = integration.batch;
    const nBatches = sanitizeCount(integration.n_batches);
    if (nBatches !== null) out.integration.nBatches = nBatches;
  }
  const mixing = s.sample_mixing && typeof s.sample_mixing === 'object' ? s.sample_mixing : null;
  if (mixing) {
    const n = sanitizeCount(mixing.n_clusters);
    const oneCondition = sanitizeCount(mixing.clusters_one_condition);
    const oneSample = sanitizeCount(mixing.clusters_one_sample);
    if (n !== null && oneCondition !== null && oneSample !== null && oneCondition <= n && oneSample <= n) {
      out.clustersOneCondition = oneCondition;
      out.clustersOneSample = oneSample;
    }
  }
  const assays = sanitizeNameList(s.assays);
  if (assays.length) out.assays = assays;
  // Spatial runs: sections, their tissue image names, and the genes ranked
  // highest by Moran's I (spatial autocorrelation).
  const nSections = sanitizeCount(s.n_sections);
  if (nSections !== null) out.nSections = nSections;
  const images = sanitizeNameList(s.images, 16, 64);
  if (images.length) out.images = images;
  if (Array.isArray(s.spatially_variable_genes)) {
    const genes = [];
    for (const row of s.spatially_variable_genes) {
      const gene = sanitizeRuntimeField(row?.gene, 64);
      const moransI = typeof row?.morans_i === 'number' && Number.isFinite(row.morans_i) ? row.morans_i : null;
      if (gene && moransI !== null) genes.push({ gene, moransI });
      if (genes.length >= 20) break;
    }
    if (genes.length) out.spatiallyVariableGenes = genes;
  }
  // Cluster pairs that border each other on the tissue most, by z-score.
  if (Array.isArray(s.neighbouring_clusters)) {
    const pairs = [];
    for (const row of s.neighbouring_clusters) {
      const a = sanitizeRuntimeField(row?.cluster_a, 64);
      const b = sanitizeRuntimeField(row?.cluster_b, 64);
      const z = typeof row?.z === 'number' && Number.isFinite(row.z) ? row.z : null;
      if (a && b && z !== null) pairs.push({ clusterA: a, clusterB: b, z });
      if (pairs.length >= 10) break;
    }
    if (pairs.length) out.neighbouringClusters = pairs;
  }

  // Cluster sizes: a bounded list of non-negative counts (never per-cell data).
  if (Array.isArray(s.cluster_sizes)) {
    const sizes = [];
    for (const v of s.cluster_sizes) {
      const n = sanitizeCount(v);
      if (n !== null) sizes.push(n);
      if (sizes.length >= 256) break;
    }
    if (sizes.length) out.clusterSizes = sizes;
  }

  const method = sanitizeRuntimeField(s.normalization_method);
  if (method) out.normalizationMethod = method;
  const res =
    typeof s.resolution === 'number' && Number.isFinite(s.resolution) ? s.resolution : null;
  if (res !== null) out.resolution = res;
  if (['raw', 'qc', 'normalize', 'pca', 'cluster', 'umap', 'annotate'].includes(s.stage)) out.stage = s.stage;

  const sv = sanitizeRuntimeField(b.seurat_version || (b.versions && b.versions.seurat_version));
  if (sv) out.seuratVersion = sv;
  const rv = sanitizeRuntimeField(b.r_version || (b.versions && b.versions.r_version));
  if (rv) out.rVersion = rv;

  const usedSeed = sanitizeCount(s.used_seed);
  if (usedSeed !== null) out.usedSeed = usedSeed;

  return out;
}

function sanitizeCheckpointInfo(body) {
  const b = body && typeof body === 'object' ? body : {};
  const c = b.checkpoint && typeof b.checkpoint === 'object' ? b.checkpoint : {};
  return {
    saved: c.saved === true,
    checksumSha256: sanitizeChecksum(c.checksum_sha256),
    sizeBytes: sanitizeCount(c.size_bytes),
  };
}

function sanitizeLoadSummary(body) {
  const b = body && typeof body === 'object' ? body : {};
  const out = { loaded: b.loaded === true };
  // Whether R re-verified the checkpoint file checksum before deserializing.
  out.checksumVerified = b.checksum_verified === true;
  if (!out.loaded) return out;

  const runtimeInstanceId = sanitizeRuntimeField(b.runtime_instance_id);
  if (runtimeInstanceId) {
    out.runtimeInstanceHash = crypto.createHash('sha256').update(runtimeInstanceId).digest('hex');
  }

  const cls = sanitizeRuntimeField(b.class);
  if (cls) out.class = cls;

  const nCells = sanitizeCount(b.n_cells);
  if (nCells !== null) out.nCells = nCells;
  const nFeatures = sanitizeCount(b.n_features);
  if (nFeatures !== null) out.nFeatures = nFeatures;

  const assays = sanitizeNameList(b.assays);
  if (assays.length) out.assays = assays;
  const reductions = sanitizeNameList(b.reductions);
  if (reductions.length) out.reductions = reductions;

  const nMeta = sanitizeCount(b.n_meta_fields);
  if (nMeta !== null) out.nMetaFields = nMeta;
  const metaFields = sanitizeNameList(b.meta_fields);
  if (metaFields.length) out.metaFields = metaFields;

  const sv = sanitizeRuntimeField(b.seurat_version);
  if (sv) out.seuratVersion = sv;
  const rv = sanitizeRuntimeField(b.r_version);
  if (rv) out.rVersion = rv;

  return out;
}

function sanitizeStatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (Math.abs(value) > 1e12) return null;
  if (value === 0) return 0;
  return Number(value.toPrecision(6));
}

function sanitizeDegSummary(body) {
  const b = body && typeof body === 'object' ? body : {};
  const s = b.summary && typeof b.summary === 'object' ? b.summary : {};
  const out = {};

  const groupBy = sanitizeRuntimeField(s.group_by);
  if (groupBy) out.groupBy = groupBy;
  const testUse = sanitizeRuntimeField(s.test_use);
  if (testUse) out.testUse = testUse;
  const assay = sanitizeRuntimeField(s.assay);
  if (assay) out.assay = assay;

  const nGroups = sanitizeCount(s.n_groups);
  if (nGroups !== null) out.nGroups = nGroups;
  // Group LABELS only (e.g. cluster ids) — bounded list of short safe strings.
  const groups = sanitizeNameList(s.groups, 256);
  if (groups.length) out.groups = groups;

  const nMarkersTotal = sanitizeCount(s.n_markers_total);
  if (nMarkersTotal !== null) out.nMarkersTotal = nMarkersTotal;

  // Per-group marker counts: a bounded list of { group, n } (never per-cell data).
  if (Array.isArray(s.markers_per_group)) {
    const perGroup = [];
    for (const row of s.markers_per_group) {
      if (!row || typeof row !== 'object') continue;
      const g = sanitizeRuntimeField(row.group);
      const n = sanitizeCount(row.n);
      if (g !== null && n !== null) perGroup.push({ group: g, n });
      if (perGroup.length >= 256) break;
    }
    if (perGroup.length) out.markersPerGroup = perGroup;
  }

  // Top-N markers per group: SAFE columns only, doubly bounded (per-row sanitize + a hard
  // overall row cap). group/gene are name-safe strings; the rest are bounded numbers.
  if (Array.isArray(s.top_markers)) {
    const rows = [];
    // Must match R completion_receipt_safe_value() so normal publication and
    // receipt recovery persist the exact same bounded scientific summary.
    const MAX_TOP_ROWS = 256;
    for (const r of s.top_markers) {
      if (!r || typeof r !== 'object') continue;
      const group = sanitizeRuntimeField(r.group);
      const gene = sanitizeRuntimeField(r.gene);
      if (group === null || gene === null) continue;
      const safeRow = { group, gene };
      const avg = sanitizeStatNumber(r.avg_log2FC);
      if (avg !== null) safeRow.avgLog2FC = avg;
      const p1 = sanitizeStatNumber(r.pct_1);
      if (p1 !== null) safeRow.pct1 = p1;
      const p2 = sanitizeStatNumber(r.pct_2);
      if (p2 !== null) safeRow.pct2 = p2;
      const padj = sanitizeStatNumber(r.p_val_adj);
      if (padj !== null) safeRow.pValAdj = padj;
      const rank = sanitizeCount(r.rank);
      if (rank !== null) safeRow.rank = rank;
      rows.push(safeRow);
      if (rows.length >= MAX_TOP_ROWS) break;
    }
    if (rows.length) out.topMarkers = rows;
  }

  const sv = sanitizeRuntimeField(b.seurat_version || (b.versions && b.versions.seurat_version));
  if (sv) out.seuratVersion = sv;
  const rv = sanitizeRuntimeField(b.r_version || (b.versions && b.versions.r_version));
  if (rv) out.rVersion = rv;

  return out;
}

function sanitizeDegResultInfo(body) {
  const b = body && typeof body === 'object' ? body : {};
  const r = b.result && typeof b.result === 'object' ? b.result : {};
  return {
    saved: r.saved === true,
    checksumSha256: sanitizeChecksum(r.checksum_sha256),
    sizeBytes: sanitizeCount(r.size_bytes),
    nRows: sanitizeCount(r.n_rows),
  };
}

function sanitizeExplorationSummary(body) {
  const source = body && typeof body === 'object' ? body : {};
  const recipe = sanitizeRuntimeField(source.recipe, 64);
  const out = {
    recipe: ['overview', 'feature_by_group', 'metadata_distribution', 'group_composition', 'spatial_neighbourhood', 'resolution_sweep'].includes(recipe)
      ? recipe
      : 'overview',
    panels: [],
  };
  const nCells = sanitizeCount(source.n_cells);
  const nFeatures = sanitizeCount(source.n_features);
  if (nCells !== null) out.nCells = nCells;
  if (nFeatures !== null) out.nFeatures = nFeatures;
  out.metadataFields = sanitizeNameList(source.metadata_fields, 128, 128);

  const panels = Array.isArray(source.panels) ? source.panels : [];
  for (const panel of panels.slice(0, 24)) {
    if (!panel || typeof panel !== 'object') continue;
    const type = sanitizeRuntimeField(panel.type, 32);
    if (!['histogram', 'bar', 'feature_group', 'composition', 'neighbourhood', 'spatial_genes', 'sweep_sizes', 'sweep_flows', 'sweep_labels'].includes(type)) continue;
    const safe = {
      type,
      title: sanitizeRuntimeField(panel.title, 160) || 'Exploratory summary',
      rows: [],
    };
    const field = sanitizeRuntimeField(panel.field, 128);
    if (field) safe.field = field;
    const rows = Array.isArray(panel.rows) ? panel.rows : [];
    for (const row of rows.slice(0, 512)) {
      if (!row || typeof row !== 'object') continue;
      const clean = {};
      for (const key of ['label', 'feature', 'group', 'split', 'condition']) {
        // Metadata values are kept exactly when they fit the method library's
        // label grammar, so they join with method outputs and R objects.
        const value = typeof row[key] === 'string' && CELL_LEVEL.test(row[key]) ? row[key] : sanitizeRuntimeField(row[key], 128);
        if (value) clean[key] = value;
      }
      for (const key of [
        'start',
        'end',
        'count',
        'average',
        'pct_detected',
        'q25',
        'median',
        'q75',
        'fraction',
        'z',
        'morans_i',
        'resolution',
        'to_resolution',
      ]) {
        const value = sanitizeStatNumber(row[key]);
        if (value !== null) clean[{ pct_detected: 'pctDetected', morans_i: 'moransI', to_resolution: 'toResolution' }[key] || key] = value;
      }
      if (Object.keys(clean).length > 0) safe.rows.push(clean);
    }
    if (safe.rows.length > 0) out.panels.push(safe);
  }
  return out;
}

function sanitizeEnrichmentSummary(body) {
  const b = body && typeof body === 'object' ? body : {};
  const s = b.summary && typeof b.summary === 'object' ? b.summary : {};
  const out = {};

  for (const [source, target] of [
    ['method', 'method'],
    ['group_by', 'groupBy'],
    ['assay', 'assay'],
    ['species', 'species'],
    ['gene_set_collection', 'geneSetCollection'],
    ['rank_metric', 'rankMetric'],
  ]) {
    const value = sanitizeRuntimeField(s[source], 80);
    if (value) out[target] = value;
  }

  if (s.comparison && typeof s.comparison === 'object') {
    const targetGroup = sanitizeRuntimeField(s.comparison.target_group, 80);
    const reference = sanitizeRuntimeField(s.comparison.reference, 80);
    if (targetGroup || reference) {
      out.comparison = {};
      if (targetGroup) out.comparison.targetGroup = targetGroup;
      if (reference) out.comparison.reference = reference;
    }
  }

  for (const [source, target] of [
    ['input_gene_count', 'inputGeneCount'],
    ['mapped_gene_count', 'mappedGeneCount'],
    ['tested_pathway_count', 'testedPathwayCount'],
    ['significant_pathway_count', 'significantPathwayCount'],
  ]) {
    const value = sanitizeCount(s[source]);
    if (value !== null) out[target] = value;
  }
  const mappingRate = sanitizeStatNumber(s.mapping_rate);
  if (mappingRate !== null && mappingRate >= 0 && mappingRate <= 1) {
    out.mappingRate = mappingRate;
  }

  if (s.package_versions && typeof s.package_versions === 'object') {
    const versions = {};
    for (const [source, target] of [
      ['r', 'r'],
      ['seurat', 'seurat'],
      ['annotation_dbi', 'annotationDbi'],
      ['go_db', 'goDb'],
      ['cluster_profiler', 'clusterProfiler'],
      ['fgsea', 'fgsea'],
      ['organism_db', 'organismDb'],
    ]) {
      const value = sanitizeRuntimeField(s.package_versions[source], 64);
      if (value) versions[target] = value;
    }
    if (Object.keys(versions).length) out.packageVersions = versions;
  }

  if (Array.isArray(s.top_pathways)) {
    const rows = [];
    for (const row of s.top_pathways) {
      if (!row || typeof row !== 'object') continue;
      const id = sanitizeRuntimeField(row.pathway_id, 80);
      const rawName = typeof row.pathway_name === 'string' ? row.pathway_name : '';
      const pathLikeName = /(?:[A-Za-z]:[\\/]|[\\/]|https?:|file:)/i.test(rawName);
      const name = pathLikeName ? null : sanitizeRuntimeField(rawName, 160);
      if (!id || !name) continue;
      const safe = { id, name };
      const nes = sanitizeStatNumber(row.normalized_enrichment_score);
      const pValue = sanitizeStatNumber(row.p_value);
      const adjustedPValue = sanitizeStatNumber(row.adjusted_p_value);
      const setSize = sanitizeCount(row.set_size);
      if (nes !== null) safe.normalizedEnrichmentScore = nes;
      if (pValue !== null && pValue >= 0 && pValue <= 1) safe.pValue = pValue;
      if (adjustedPValue !== null && adjustedPValue >= 0 && adjustedPValue <= 1) {
        safe.adjustedPValue = adjustedPValue;
      }
      if (setSize !== null) safe.setSize = setSize;
      if (typeof row.significant === 'boolean') safe.significant = row.significant;
      const direction = sanitizeRuntimeField(row.direction, 16);
      if (direction === 'positive' || direction === 'negative' || direction === 'neutral') {
        safe.direction = direction;
      }
      rows.push(safe);
      if (rows.length >= 25) break;
    }
    if (rows.length) out.topPathways = rows;
  }
  out.warnings = sanitizeNameList(s.warnings, 32, 160);
  return out;
}

function sanitizeEnrichmentResultInfo(body) {
  const result = sanitizeDegResultInfo(body);
  if (result.sizeBytes !== null && result.sizeBytes > 50 * 1024 * 1024) {
    result.saved = false;
  }
  if (result.nRows !== null && result.nRows > 100000) result.saved = false;
  return result;
}

const CONDITION_SKIP_REASONS = ['few_cells', 'unit_spans_batches', 'confounded', 'few_expressed_genes'];

// Why each cell type was skipped, and the samples or donors short of cells.
function sanitizeConditionSkipDetails(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value.slice(0, 128)) {
    if (!item || typeof item !== 'object') continue;
    const cellType = sanitizeRuntimeField(item.cell_type, 100);
    if (!cellType || !CONDITION_SKIP_REASONS.includes(item.reason)) continue;
    const shortUnits = (Array.isArray(item.short_units) ? item.short_units.slice(0, 64) : [])
      .map((unit) => ({
        unit: sanitizeRuntimeField(unit && unit.unit, 100),
        condition: sanitizeRuntimeField(unit && unit.condition, 20),
        cells: sanitizeCount(unit && unit.cells, 10000000),
      }))
      .filter((unit) => unit.unit && unit.cells !== null);
    out.push({ cellType, reason: item.reason, shortUnits });
  }
  return out;
}

function sanitizeConditionComparisonSummary(body) {
  const source =
    body && typeof body === 'object' && body.summary && typeof body.summary === 'object'
      ? body.summary
      : {};
  const top = Array.isArray(source.top_results) ? source.top_results.slice(0, 50) : [];
  return {
    method: sanitizeRuntimeField(source.method, 40),
    countAssay: ['RNA', 'Spatial'].includes(source.count_assay) ? source.count_assay : null,
    cellTypeColumn: sanitizeRuntimeField(source.cell_type_column, 64),
    unitOfReplication: sanitizeRuntimeField(source.unit_of_replication, 20),
    paired: source.paired === true,
    modelFormula: CONDITION_MODEL_FORMULAS.includes(source.model_formula)
      ? source.model_formula
      : null,
    sampleCount: sanitizeCount(source.sample_count, 1000),
    testedCellTypeCount: sanitizeCount(source.tested_cell_type_count, 1000),
    testedGeneCount: sanitizeCount(source.tested_gene_count, 100000),
    significantResultCount: sanitizeCount(source.significant_result_count, 500000),
    skippedCellTypes: sanitizeNameList(source.skipped_cell_types, 128, 100),
    skippedDetails: sanitizeConditionSkipDetails(source.skipped_details),
    minCellsPerUnit: sanitizeCount(source.min_cells_per_unit, 100000),
    warnings: sanitizeNameList(source.warnings, 32, 160),
    packageVersions: {
      r: sanitizeRuntimeField(source.package_versions && source.package_versions.r, 40),
      seurat: sanitizeRuntimeField(source.package_versions && source.package_versions.seurat, 40),
      edgeR: sanitizeRuntimeField(source.package_versions && source.package_versions.edger, 40),
      limma: sanitizeRuntimeField(source.package_versions && source.package_versions.limma, 40),
    },
    topResults: top
      .map((row) => ({
        cellType: sanitizeRuntimeField(row && row.cell_type, 100),
        gene: sanitizeRuntimeField(row && row.gene, 100),
        logFc: sanitizeStatNumber(row && row.log_fc),
        logCpm: sanitizeStatNumber(row && row.log_cpm),
        pValue: sanitizeStatNumber(row && row.p_value),
        fdr: sanitizeStatNumber(row && row.fdr),
      }))
      .filter((row) => row.cellType && row.gene),
  };
}

function sanitizeCellChatEnum(value, allowed) {
  return typeof value === 'string' && allowed.includes(value) ? value : null;
}

function sanitizeCellChatText(value, maxLen = 80) {
  // Unlike a generic runtime label, this content can appear in the public
  // CellChat preview. Reject path/URL-shaped source values outright rather than
  // merely stripping separators and retaining an accidental secret segment.
  if (typeof value === 'string' && /(?:[A-Za-z]:[\\/]|[\\/]|https?:|file:)/i.test(value)) {
    return null;
  }
  return sanitizeRuntimeField(value, maxLen);
}

function sanitizeCellChatGroup(value) {
  if (typeof value !== 'string') return null;
  const match = /^Group ([1-9]\d*)$/.exec(value);
  if (!match) return null;
  const index = Number(match[1]);
  if (!Number.isSafeInteger(index) || index > 32) return null;
  return `Group ${index}`;
}

function sanitizeCellChatProbability(value) {
  const n = sanitizeStatNumber(value);
  return n !== null && n >= 0 ? n : null;
}

function sanitizeCellChatPValue(value) {
  const n = sanitizeStatNumber(value);
  return n !== null && n >= 0 && n <= 1 ? n : null;
}

function sanitizeCellChatWarnings(value) {
  if (!Array.isArray(value)) return [];
  const warnings = [];
  for (const item of value) {
    const text = sanitizeCellChatText(item, 160);
    if (text) warnings.push(text);
    if (warnings.length >= 32) break;
  }
  return warnings;
}

function sanitizeCellChatSummary(body) {
  const b = body && typeof body === 'object' ? body : {};
  const s = b.summary && typeof b.summary === 'object' ? b.summary : {};
  const out = {};

  const method = sanitizeCellChatText(s.method, 80);
  if (method) out.method = method;
  const analysisIntent = sanitizeCellChatEnum(s.analysis_intent, ['single_context']);
  if (analysisIntent) out.analysisIntent = analysisIntent;
  const groupBy = sanitizeCellChatEnum(s.group_by, ['seurat_clusters', 'ident']);
  if (groupBy) out.groupBy = groupBy;
  const assay = sanitizeCellChatEnum(s.assay, ['RNA']);
  if (assay) out.assay = assay;
  const species = sanitizeCellChatEnum(s.species, ['human', 'mouse']);
  if (species) out.species = species;
  const databaseCategory = sanitizeCellChatEnum(s.database_category, [
    'all',
    'secreted_signaling',
    'ecm_receptor',
    'cell_cell_contact',
  ]);
  if (databaseCategory) out.databaseCategory = databaseCategory;
  const pValueCutoff = sanitizeCellChatPValue(s.p_value_cutoff);
  if (pValueCutoff !== null && pValueCutoff >= 0.000001 && pValueCutoff <= 0.1) {
    out.pValueCutoff = pValueCutoff;
  }

  for (const [source, target] of [
    ['input_cell_count', 'inputCellCount'],
    ['analyzed_cell_count', 'analyzedCellCount'],
    ['input_group_count', 'inputGroupCount'],
    ['analyzed_group_count', 'analyzedGroupCount'],
    ['excluded_group_count', 'excludedGroupCount'],
    ['candidate_interaction_count', 'candidateInteractionCount'],
    ['retained_interaction_count', 'retainedInteractionCount'],
    ['retained_pathway_count', 'retainedPathwayCount'],
  ]) {
    const value = sanitizeCount(s[source]);
    if (value !== null) out[target] = value;
  }

  const groups = [];
  if (Array.isArray(s.groups)) {
    for (const row of s.groups) {
      if (!row || typeof row !== 'object') continue;
      const group = sanitizeCellChatGroup(row.group);
      const inputCells = sanitizeCount(row.input_cells);
      const analyzedCells = sanitizeCount(row.analyzed_cells);
      if (group && inputCells !== null && analyzedCells !== null && analyzedCells <= inputCells) {
        groups.push({ group, inputCells, analyzedCells });
      }
      if (groups.length >= 64) break;
    }
  }
  out.groups = groups;

  const excludedGroups = [];
  if (Array.isArray(s.excluded_groups)) {
    for (const row of s.excluded_groups) {
      if (!row || typeof row !== 'object') continue;
      const group = sanitizeCellChatGroup(row.group);
      const inputCells = sanitizeCount(row.input_cells);
      const reason = sanitizeCellChatText(row.reason, 80);
      if (group && inputCells !== null && reason)
        excludedGroups.push({ group, inputCells, reason });
      if (excludedGroups.length >= 64) break;
    }
  }
  out.excludedGroups = excludedGroups;

  const versions = {};
  if (s.package_versions && typeof s.package_versions === 'object') {
    for (const key of ['r', 'seurat', 'cellchat', 'cellchat_db']) {
      const value = sanitizeCellChatText(s.package_versions[key], 80);
      if (value) versions[key === 'cellchat_db' ? 'cellchatDb' : key] = value;
    }
  }
  out.packageVersions = versions;

  const topInteractions = [];
  if (Array.isArray(s.top_interactions)) {
    for (const row of s.top_interactions) {
      if (!row || typeof row !== 'object') continue;
      const source = sanitizeCellChatGroup(row.source);
      const target = sanitizeCellChatGroup(row.target);
      const interaction = sanitizeCellChatText(row.interaction, 160);
      const pathway = sanitizeCellChatText(row.pathway, 160);
      const probability = sanitizeCellChatProbability(row.probability);
      const pValue = sanitizeCellChatPValue(row.p_value);
      const category = sanitizeCellChatEnum(row.category, [
        'all',
        'secreted_signaling',
        'ecm_receptor',
        'cell_cell_contact',
      ]);
      if (
        source &&
        target &&
        interaction &&
        pathway &&
        probability !== null &&
        pValue !== null &&
        pValue <= pValueCutoff &&
        category
      ) {
        topInteractions.push({
          source,
          target,
          interaction,
          pathway,
          probability,
          pValue,
          category,
        });
      }
      if (topInteractions.length >= 100) break;
    }
  }
  out.topInteractions = topInteractions;

  const topPathways = [];
  if (Array.isArray(s.top_pathways)) {
    for (const row of s.top_pathways) {
      if (!row || typeof row !== 'object') continue;
      const source = sanitizeCellChatGroup(row.source);
      const target = sanitizeCellChatGroup(row.target);
      const pathway = sanitizeCellChatText(row.pathway, 160);
      const probability = sanitizeCellChatProbability(row.probability);
      const pValue = sanitizeCellChatPValue(row.p_value);
      if (
        source &&
        target &&
        pathway &&
        probability !== null &&
        pValue !== null &&
        pValue <= pValueCutoff
      ) {
        topPathways.push({ source, target, pathway, probability, pValue });
      }
      if (topPathways.length >= 100) break;
    }
  }
  out.topPathways = topPathways;
  out.warnings = sanitizeCellChatWarnings(s.warnings);
  return out;
}

function isCompleteCellChatSummary(summary) {
  if (!summary || typeof summary !== 'object') return false;
  const scalarKeys = [
    'method',
    'analysisIntent',
    'groupBy',
    'assay',
    'species',
    'databaseCategory',
    'pValueCutoff',
    'inputCellCount',
    'analyzedCellCount',
    'inputGroupCount',
    'analyzedGroupCount',
    'excludedGroupCount',
    'candidateInteractionCount',
    'retainedInteractionCount',
    'retainedPathwayCount',
  ];
  if (scalarKeys.some((key) => !Object.prototype.hasOwnProperty.call(summary, key))) return false;
  if (
    !Array.isArray(summary.groups) ||
    !Array.isArray(summary.excludedGroups) ||
    !Array.isArray(summary.topInteractions) ||
    !Array.isArray(summary.topPathways) ||
    !Array.isArray(summary.warnings) ||
    !summary.packageVersions ||
    typeof summary.packageVersions !== 'object'
  )
    return false;
  if (
    summary.inputCellCount < summary.analyzedCellCount ||
    summary.inputGroupCount < summary.analyzedGroupCount ||
    summary.excludedGroupCount !== summary.excludedGroups.length ||
    summary.analyzedGroupCount !== summary.groups.length ||
    summary.inputGroupCount !== summary.analyzedGroupCount + summary.excludedGroupCount ||
    summary.inputGroupCount < 2 ||
    summary.inputGroupCount > 32 ||
    summary.analyzedGroupCount < 2 ||
    summary.analyzedGroupCount > 32 ||
    summary.candidateInteractionCount < summary.retainedInteractionCount ||
    summary.retainedInteractionCount > MAX_CELLCHAT_RESULT_ROWS ||
    !summary.groups.every((row) => sanitizeCellChatGroup(row.group) === row.group) ||
    !summary.excludedGroups.every((row) => sanitizeCellChatGroup(row.group) === row.group) ||
    !summary.topInteractions.every(
      (row) =>
        sanitizeCellChatGroup(row.source) === row.source &&
        sanitizeCellChatGroup(row.target) === row.target &&
        row.pValue <= summary.pValueCutoff
    ) ||
    !summary.topPathways.every(
      (row) =>
        sanitizeCellChatGroup(row.source) === row.source &&
        sanitizeCellChatGroup(row.target) === row.target &&
        row.pValue <= summary.pValueCutoff
    ) ||
    (summary.retainedInteractionCount > 0 && summary.topInteractions.length === 0) ||
    (summary.retainedPathwayCount > 0 && summary.topPathways.length === 0)
  )
    return false;
  // A pathway-level aggregation can legitimately contain more retained
  // source/target rows than the interaction-level table after CellChat's
  // respective filters. It is therefore not a safe invariant to compare
  // `retainedPathwayCount` with `candidateInteractionCount` here.
  return ['r', 'seurat', 'cellchat', 'cellchatDb'].every(
    (key) => typeof summary.packageVersions[key] === 'string'
  );
}

function sanitizeCellChatResultInfo(body) {
  const result = sanitizeDegResultInfo(body);
  if (result.sizeBytes !== null && result.sizeBytes > 50 * 1024 * 1024) result.saved = false;
  if (result.nRows !== null && result.nRows > MAX_CELLCHAT_RESULT_ROWS) result.saved = false;
  return result;
}

module.exports = {
  sanitizeCellMetadata,
  sanitizeRuntimeField,
  sanitizeCount,
  sanitizeNameList,
  sanitizeInspectionSummary,
  sanitizeChecksum,
  sanitizePipelineSummary,
  sanitizeCheckpointInfo,
  sanitizeLoadSummary,
  sanitizeStatNumber,
  sanitizeDegSummary,
  sanitizeDegResultInfo,
  sanitizeExplorationSummary,
  sanitizeEnrichmentSummary,
  sanitizeEnrichmentResultInfo,
  sanitizeConditionComparisonSummary,
  sanitizeCellChatGroup,
  sanitizeCellChatSummary,
  isCompleteCellChatSummary,
  sanitizeCellChatResultInfo,
};
