'use strict';
const { coverageFromMetrics, coverageWarning } = require('../resourceAdmission/coverage');
const { codedError } = require('../policy/agentCapabilities');
const { parseMetadata } = require('../resourceAdmission/summaries');
const storage = require('../storage');
const { parseDelimited } = require('../artifactPreviews');
const TABLES = new Set(['deg_markers', 'enrichment_results', 'cellchat_results', 'condition_de_results']);
const SUMMARY_KEYS = new Set([
  'nCells',
  'nFeatures',
  'completedStage',
  'diagnostics',
  'preFilterCells',
  'postFilterCells',
  'percentMtAvailable',
  'nVariableFeatures',
  'nPcs',
  'nClusters',
  'clusterSizes',
  'reductions',
  // Spatial runs: sections, tissue images, Moran's I genes, bordering clusters.
  'nSections',
  'images',
  'spatiallyVariableGenes',
  'neighbouringClusters',
  'integration',
  'clustersOneCondition',
  'clustersOneSample',
  'cellMetadata',
  'normalizationMethod',
  'resolution',
  'usedSeed',
  'seuratVersion',
  'rVersion',
  'groupBy',
  'assay',
  'testUse',
  'nGroups',
  'groups',
  'nMarkersTotal',
  'markersPerGroup',
  'topMarkers',
  'topPathways',
  'topInteractions',
  'panels',
  'nPathways',
  'nInteractions',
  'nRankedGenes',
  'targetGroup',
  'species',
  'databaseCategory',
  'analysisIntent',
  'parameters',
  'recipe'
]);
SUMMARY_KEYS.add('investigation');
for (const key of ['nSamples', 'conditions', 'samplesPerCondition']) SUMMARY_KEYS.add(key);
for (const key of [
  'method',
  'comparison',
  'geneSetCollection',
  'rankMetric',
  'inputGeneCount',
  'mappedGeneCount',
  'mappingRate',
  'testedPathwayCount',
  'significantPathwayCount',
  'packageVersions',
  'warnings',
  'features',
  'database',
  'minCells',
  'nBoot',
  'groupSizes',
  'testedInteractions',
  'significantInteractions',
  'contrast',
  'design',
  'nSamples',
  'nGenes',
  'nSignificant',
  'replication',
  'limitations'
])
  SUMMARY_KEYS.add(key);
for (const key of [
  'inputCellCount',
  'analyzedCellCount',
  'inputGroupCount',
  'analyzedGroupCount',
  'excludedGroupCount',
  'candidateInteractionCount',
  'retainedInteractionCount',
  'retainedPathwayCount',
  'excludedGroups',
  'pValueCutoff',
  'cellTypeColumn',
  'unitOfReplication',
  'paired',
  'modelFormula',
  'sampleCount',
  'testedCellTypeCount',
  'testedGeneCount',
  'significantResultCount',
  'skippedCellTypes',
  'skippedDetails',
  'minCellsPerUnit',
  'topResults'
])
  SUMMARY_KEYS.add(key);
for (const key of ['contrastId', 'inferential', 'missingFeatures', 'populations']) SUMMARY_KEYS.add(key);
// The named tables a standard-figure bundle carries (read with --table <name>).
function figureTables(row, metadata) {
  if (row.mime_type !== 'application/vnd.cairn.figure+json' || metadata.kind !== 'standard_figure') return [];
  const tables = metadata.summary?.investigation?.tables;
  if (!tables || typeof tables !== 'object') return [];
  return Object.entries(tables)
    .filter(([name]) => /^[a-z_]{1,40}$/.test(name))
    .map(([name, info]) => ({ name, rows: Number(info?.rows) || 0 }));
}
function bounded(value, depth = 0, budget = { left: 10000 }) {
  if (--budget.left < 0 || depth > 8) return null;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string')
    return value.length <= 200 && ![...value].some(c => c.charCodeAt(0) < 32) && !/[\\/]/.test(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 256).map(v => bounded(v, depth + 1, budget));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => /^[A-Za-z0-9_.-]{1,80}$/.test(k))
        .slice(0, 100)
        .map(([k, v]) => [k, bounded(v, depth + 1, budget)])
    );
  return null;
}
function tableCell(value) {
  if (typeof value !== 'string') return bounded(value);
  // Reviewed tables contain slash-delimited leading-edge gene identifiers.
  // Keep these scientific strings while still refusing absolute paths/URLs.
  if (
    value.length > 2000 ||
    [...value].some(c => c.charCodeAt(0) < 32) ||
    /^(?:[A-Za-z]:[\\/]|[\\/]|https?:|file:)/i.test(value) ||
    value.includes('\\') ||
    /(^|\/)\.\.(\/|$)/.test(value)
  )
    return null;
  return value;
}
function tableGroupFilter(type, group) {
  if (group === undefined) return undefined;
  const column = { deg_markers: 'cluster', condition_de_results: 'cell_type' }[type];
  if (!column || typeof group !== 'string' || !/^[A-Za-z0-9 ._+()-]{1,80}$/.test(group))
    throw codedError(
      'INVALID_INPUT',
      'Group filtering is supported only for marker or condition-DE tables with a bounded label.',
      400
    );
  return (columns, row) => {
    const index = columns.indexOf(column);
    if (index < 0) throw codedError('INVALID_ARTIFACT', 'The declared group column is missing.', 409);
    return row[index] === group;
  };
}
// One page of a result CSV, optionally for one group (cluster) and sorted by a
// column: "avg_log2FC" sorts largest first, "p_val_adj:asc" smallest first.
// Numbers sort numerically; rows without a number go last.
const MAX_TABLE_PAGE = 2000;
// where: "<column>=<value>[,<value>...]" keeps rows whose column is one of
// the values, e.g. "gene=ISG15,MX1" for those genes in every cell type.
function whereFilter(where) {
  if (where === undefined) return undefined;
  const match = typeof where === 'string' && /^([A-Za-z0-9_.]{1,64})=([^=]{1,2000})$/.exec(where);
  if (!match) throw codedError('INVALID_INPUT', 'where is "<column>=<value>[,<value>...]", e.g. "gene=ISG15,MX1".', 400);
  const values = new Set(match[2].split(',').map((value) => value.trim()).filter(Boolean).slice(0, 200));
  let index;
  return (columns, row) => {
    if (index === undefined) {
      index = columns.indexOf(match[1]);
      if (index < 0) throw codedError('INVALID_INPUT', `No column named ${match[1]}. Columns: ${columns.join(', ')}.`, 400);
    }
    return values.has(row[index]);
  };
}

function tablePage(textValue, type, { offset = 0, limit = 50, group, sort, where } = {}) {
  const byGroup = tableGroupFilter(type, group);
  const byWhere = whereFilter(where);
  const rowFilter = byGroup && byWhere ? (columns, row) => byGroup(columns, row) && byWhere(columns, row) : byGroup || byWhere;
  if (sort === undefined) {
    return parseDelimited(textValue, ',', { offset, limit, rowFilter });
  }
  const match = typeof sort === 'string' && /^([A-Za-z0-9_.]{1,64})(?::(asc|desc))?$/.exec(sort);
  if (!match) throw codedError('INVALID_INPUT', 'sort is a column name, optionally with :asc or :desc.', 400);
  const all = parseDelimited(textValue, ',', { offset: 0, limit: 200000, rowFilter });
  const index = all.columns.indexOf(match[1]);
  if (index < 0) throw codedError('INVALID_INPUT', `No column named ${match[1]}. Columns: ${all.columns.join(', ')}.`, 400);
  const direction = match[2] === 'asc' ? 1 : -1;
  const key = (row) => {
    const n = Number(row[index]);
    return row[index] === '' || !Number.isFinite(n) ? null : n;
  };
  const rows = all.rows.slice().sort((a, b) => {
    const x = key(a); const y = key(b);
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
    return (x - y) * direction;
  });
  return {
    ...all, rows: rows.slice(offset, offset + limit), offset, limit,
    hasMore: offset + limit < rows.length, totalRows: rows.length, sort,
  };
}

// Distinct values of a table's group column (clusters), in first-seen order.
function tableGroups(textValue, type) {
  const column = { deg_markers: 'cluster', condition_de_results: 'cell_type' }[type];
  if (!column) return [];
  const seen = new Set();
  parseDelimited(textValue, ',', { offset: 0, limit: 0, rowFilter: (columns, row) => {
    const index = columns.indexOf(column);
    if (index >= 0 && seen.size < 500) seen.add(row[index]);
    return false;
  } });
  return [...seen];
}

// Approved library methods write their outputs as JSON (tables: a list of
// row objects; metrics: one object), PNG figures and RDS files.
const TRUSTED_OUTPUT = 'trusted_method_output';
const TRUSTED_GROUP_COLUMNS = ['cell_type', 'cluster', 'group'];
// What a library method's output holds, from the catalog entry of the version
// that made it. An older run gets no text, since its outputs may differ.
function outputHelp(metadata, port) {
  const key = metadata?.method?.key;
  if (!port || typeof key !== 'string') return null;
  let method;
  try { method = require('../workflowTrust/trustedMethods').loadLibrary().methods.find((m) => m.key === key); } catch { return null; }
  if (!method) return null;
  if (method.version !== metadata.method.version) {
    return `Made by ${key} ${metadata.method.version}; the library now has ${method.version}, whose outputs may differ. Read the output before relying on its layout.`;
  }
  return method.outputs?.[port]?.help || null;
}

function trustedOutput(row, metadata) {
  if (row.artifact_type !== TRUSTED_OUTPUT) return null;
  const kind = metadata.outputType;
  const port = typeof metadata.port === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(metadata.port) ? metadata.port : null;
  return {
    port,
    table: kind === 'table' || kind === 'metrics',
    figure: kind === 'figure' && row.mime_type === 'image/png',
    metrics: kind === 'metrics',
  };
}
function jsonTable(textValue) {
  let value;
  try { value = JSON.parse(textValue); } catch { throw codedError('INVALID_ARTIFACT', 'The method output is not valid JSON.', 409); }
  const records = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : null;
  if (!records || records.length > 200000 || records.some((r) => !r || typeof r !== 'object' || Array.isArray(r)))
    throw codedError('INVALID_ARTIFACT', 'The method output is not a table.', 409);
  const columns = [];
  for (const record of records.slice(0, 1000))
    for (const key of Object.keys(record)) if (!key.startsWith('_') && !columns.includes(key) && columns.length < 200) columns.push(key);
  const cell = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v).slice(0, 2000) : v);
  return { columns, rows: records.map((r) => columns.map((c) => cell(r[c]))) };
}
function jsonTablePage(textValue, { offset = 0, limit = 50, group, sort, where } = {}) {
  const all = jsonTable(textValue);
  const groupColumn = TRUSTED_GROUP_COLUMNS.find((c) => all.columns.includes(c));
  let rows = all.rows;
  const keep = whereFilter(where);
  if (keep) rows = rows.filter((row) => keep(all.columns, row.map(String)));
  if (group !== undefined) {
    if (!groupColumn || typeof group !== 'string' || !/^[A-Za-z0-9 ._+()-]{1,80}$/.test(group))
      throw codedError('INVALID_INPUT', `This table has no group column (${TRUSTED_GROUP_COLUMNS.join(', ')}) or the group label is invalid.`, 400);
    const index = all.columns.indexOf(groupColumn);
    rows = rows.filter((row) => String(row[index]) === group);
  }
  if (sort !== undefined) {
    const match = typeof sort === 'string' && /^([A-Za-z0-9_.]{1,64})(?::(asc|desc))?$/.exec(sort);
    if (!match) throw codedError('INVALID_INPUT', 'sort is a column name, optionally with :asc or :desc.', 400);
    const index = all.columns.indexOf(match[1]);
    if (index < 0) throw codedError('INVALID_INPUT', `No column named ${match[1]}. Columns: ${all.columns.join(', ')}.`, 400);
    const direction = match[2] === 'asc' ? 1 : -1;
    const key = (row) => { const n = Number(row[index]); return row[index] === '' || !Number.isFinite(n) ? null : n; };
    rows = rows.slice().sort((a, b) => {
      const x = key(a); const y = key(b);
      if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
      return (x - y) * direction;
    });
  }
  const groups = [];
  if (groupColumn) {
    const index = all.columns.indexOf(groupColumn);
    for (const row of all.rows) {
      if (groups.length >= 500) break;
      if (!groups.includes(String(row[index]))) groups.push(String(row[index]));
    }
  }
  return {
    family: 'table', columns: all.columns, rows: rows.slice(offset, offset + limit), offset, limit,
    totalRows: rows.length, hasMore: offset + limit < rows.length, ...(sort !== undefined ? { sort } : {}),
    ...(where !== undefined ? { where } : {}),
    ...(groupColumn ? { groupColumn, groups } : {}),
  };
}
// Points out a result that is mostly skips (for example 1 of 16 cell types
// tested), which a "passed" technical validation does not say.
function coverageWarnings(metrics) {
  const warning = coverageWarning(coverageFromMetrics(metrics));
  return warning ? [warning] : [];
}

function createRunInspection({ db, admission }) {
  async function scope(actor, runId) {
    if (actor.delegation.disclosureProfile !== 'labels')
      throw codedError('DISCLOSURE_DENIED', 'Scientific inspection requires the labels disclosure profile.', 403);
    const run = await admission.getRunForAgent(actor, runId);
    if (run.state !== 'candidate_ready') {
      const why = {
        queued: 'This run is still queued; inspect it once it completes.',
        running: 'This run is still running; inspect it once it completes.',
        cancel_requested: 'This run is being canceled and has no result to inspect.',
        canceled: 'This run was canceled and has no result to inspect.',
        quarantined: 'This run finished without a usable result (quarantined), so there is nothing to inspect.',
        failed: `This run failed and has no result to inspect. ${run.failure ? run.failure.message : ''}`.trim(),
      }[run.state] || 'Only completed, non-quarantined candidates can be inspected.';
      throw codedError('RESULT_NOT_READY', why, 409);
    }
    return run;
  }
  async function readVerified(row, maximum) {
    if (Number(row.size_bytes) > maximum || Number(row.size_bytes) < 1)
      throw codedError('INSPECTION_LIMIT', 'Artifact exceeds the bounded inspection budget.', 413);
    const opened = await storage.createLocalStorageProvider().openVerifiedRead(row.storage_uri, {
      checksumSha256: row.checksum_sha256,
      sizeBytes: Number(row.size_bytes)
    });
    try { return await opened.handle.readFile(); } finally { await opened.handle.close(); }
  }
  async function inspect(actor, runId) {
    const run = await scope(actor, runId);
    const { rows } = await db.query(
      'SELECT a.id,a.artifact_type,a.metadata_json,a.mime_type,a.size_bytes,a.storage_uri,a.checksum_sha256 FROM job_artifacts a JOIN agent_runs ar ON ar.job_id=a.job_id WHERE ar.id=$1 AND ar.sponsor_user_id=$2 AND ar.project_id=$3 AND a.project_id=$3 ORDER BY a.created_at,a.id',
      [runId, actor.sponsorUserId, actor.delegation.projectId]
    );
    let summary = {};
    if (run.resultAnalysisObjectId) {
      const objects = await db.query('SELECT metadata_json FROM analysis_objects WHERE id=$1 AND project_id=$2', [
        run.resultAnalysisObjectId,
        actor.delegation.projectId
      ]);
      summary = parseMetadata(objects.rows[0]?.metadata_json).summary || {};
    }
    const scientific = value =>
      bounded(Object.fromEntries(Object.entries(value || {}).filter(([k]) => SUMMARY_KEYS.has(k))));
    // A follow-on run (markers, figures) builds on a saved clustering; its
    // cluster sizes and sample design are what the agent reads the result against.
    let input = null;
    const inputObjectId = run.inputs?.analysisObjectId;
    if (inputObjectId) {
      const source = await db.query('SELECT id, display_name, metadata_json FROM analysis_objects WHERE id=$1 AND project_id=$2', [
        inputObjectId,
        actor.delegation.projectId
      ]);
      if (source.rows[0]) {
        input = {
          analysisObjectId: source.rows[0].id,
          name: source.rows[0].display_name || null,
          summary: scientific(parseMetadata(source.rows[0].metadata_json).summary)
        };
      }
    }
    let methodMetrics = null;
    const artifacts = [];
    for (const row of rows) {
      const metadata = parseMetadata(row.metadata_json);
      const named = figureTables(row, metadata);
      const trusted = trustedOutput(row, metadata);
      // A library method's metrics output is its scientific summary.
      if (trusted?.metrics && !methodMetrics && Number(row.size_bytes) > 0 && Number(row.size_bytes) <= 64 * 1024) {
        const read = await readVerified(row, 64 * 1024).catch(() => null);
        try { methodMetrics = read ? bounded(JSON.parse(read.toString('utf8'))) : null; } catch { methodMetrics = null; }
      }
      artifacts.push({
        id: row.id,
        type: row.artifact_type,
        ...(trusted?.port ? { output: trusted.port, label: row.name } : {}),
        ...(trusted?.port && outputHelp(metadata, trusted.port) ? { about: outputHelp(metadata, trusted.port) } : {}),
        ...(trusted && metadata.outputType === 'rds'
          ? { note: 'Saved R object for R scripts: pass its id in run_r_script inputArtifacts and read it with readRDS(input_path(id)); run str() on it first. Not readable with preview_artifact.' } : {}),
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes) || null,
        tableAvailable: TABLES.has(row.artifact_type) || named.length > 0 || Boolean(trusted?.table),
        ...(named.length ? { tables: named } : {}),
        figureAvailable: row.mime_type === 'application/vnd.cairn.figure+json' || Boolean(trusted?.figure),
        summary: scientific(metadata.summary)
      });
    }
    // A run whose result is an artifact (figures, tables) has no result object
    // summary: its summary is the result artifact's.
    summary = scientific(summary);
    if (!Object.keys(summary).length && methodMetrics && typeof methodMetrics === 'object') summary = methodMetrics;
    if (!Object.keys(summary).length) {
      const primary = artifacts.find(a => a.id === run.resultArtifactId && Object.keys(a.summary || {}).length)
        || artifacts.find(a => Object.keys(a.summary || {}).length);
      summary = primary?.summary || {};
    }
    const coverage = coverageFromMetrics(methodMetrics);
    const warnings = coverageWarnings(methodMetrics);
    return {
      run,
      summary,
      ...(coverage ? { coverage } : {}),
      ...(warnings.length ? { warnings } : {}),
      ...(input ? { input } : {}),
      artifacts,
      // The artifact ids to pass to the artifact route, so a caller does not
      // try the run's summary artifact (which has no table) by mistake.
      readable: {
        tables: artifacts.flatMap(a => a.tables
          ? a.tables.map(t => ({ artifactId: a.id, type: a.type, table: t.name, rows: t.rows }))
          : a.tableAvailable ? [{ artifactId: a.id, type: a.type, ...(a.output ? { output: a.output } : {}) }] : []),
        figures: artifacts.filter(a => a.figureAvailable).map(a => (a.type === TRUSTED_OUTPUT
          ? { artifactId: a.id, type: a.type, output: a.output, formats: ['png'] }
          : { artifactId: a.id, type: a.type, formats: ['png', 'svg', 'pdf'] }))
      }
    };
  }
  async function artifact(actor, runId, artifactId, { offset = 0, limit = 50, format = 'png', table, group, sort, where } = {}) {
    await scope(actor, runId);
    if (
      !/^art_[a-f0-9]+$/.test(artifactId) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 100000 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_TABLE_PAGE
    )
      throw codedError('INVALID_INPUT', 'Invalid artifact page.', 400);
    const { rows } = await db.query(
      'SELECT a.* FROM job_artifacts a JOIN agent_runs ar ON ar.job_id=a.job_id WHERE ar.id=$1 AND ar.sponsor_user_id=$2 AND a.id=$3 AND a.project_id=$4 AND ar.project_id=$4',
      [runId, actor.sponsorUserId, artifactId, actor.delegation.projectId]
    );
    const row = rows[0];
    const figure =
      ['exploration_summary', 'study_inference_summary'].includes(row?.artifact_type) &&
      row.mime_type === 'application/vnd.cairn.figure+json' &&
      parseMetadata(row.metadata_json).kind === 'standard_figure';
    const trusted = row ? trustedOutput(row, parseMetadata(row.metadata_json)) : null;
    if (trusted && (trusted.table || trusted.figure)) {
      if (trusted.figure) {
        if (group !== undefined || table !== undefined || sort !== undefined)
          throw codedError('INVALID_INPUT', 'This output is a figure; group, table and sort apply to tables.', 400);
        if (format !== 'png') throw codedError('INVALID_INPUT', 'This method figure is available as png.', 400);
        const bytes = await readVerified(row, 12 * 1024 * 1024);
        return { artifactId, output: trusted.port, mimeType: 'image/png', sha256: row.checksum_sha256, format: 'png', imageBase64: bytes.toString('base64') };
      }
      if (table !== undefined) throw codedError('INVALID_INPUT', 'This output is a single table; omit table.', 400);
      const page = jsonTablePage((await readVerified(row, 64 * 1024 * 1024)).toString('utf8'), { offset, limit, group, sort, where });
      const about = outputHelp(parseMetadata(row.metadata_json), trusted.port);
      return {
        artifactId,
        output: trusted.port,
        ...(about ? { about } : {}),
        ...page,
        ...(group === undefined ? {} : { group, offsetBasis: 'matching_group_rows' }),
        rows: page.rows.map(r => r.map(tableCell))
      };
    }
    if (!row || (!TABLES.has(row.artifact_type) && !figure)) {
      // Name the readable files of this run, so an agent holding the summary
      // artifact id from `results` knows which id to ask for instead.
      const { rows: readable } = row ? await db.query(
        `SELECT a.id, a.artifact_type, a.mime_type, a.metadata_json FROM job_artifacts a JOIN agent_runs ar ON ar.job_id=a.job_id
          WHERE ar.id=$1 AND ar.sponsor_user_id=$2 AND a.project_id=$3 ORDER BY a.created_at, a.id`,
        [runId, actor.sponsorUserId, actor.delegation.projectId]
      ) : { rows: [] };
      const ids = readable.filter(a => TABLES.has(a.artifact_type) || (() => {
        const t = trustedOutput(a, parseMetadata(a.metadata_json));
        return Boolean(t && (t.table || t.figure));
      })() || (
        a.mime_type === 'application/vnd.cairn.figure+json' && parseMetadata(a.metadata_json).kind === 'standard_figure'
      )).map(a => a.id);
      if (trusted) {
        throw codedError('NOT_FOUND', `This output is a saved R object: read it in run_r_script (inputArtifacts, then readRDS(input_path(id))), not with preview_artifact.${ids.length ? ` Readable: ${ids.join(', ')}.` : ''}`, 404);
      }
      throw codedError('NOT_FOUND', row
        ? `This artifact is the run's summary, not a readable table or figure.${ids.length ? ` Readable: ${ids.join(', ')}.` : ''} Read it with inspect_run.`
        : 'Inspectable artifact not found.', 404);
    }
    const maximum = figure ? 12 * 1024 * 1024 : 64 * 1024 * 1024;
    if (Number(row.size_bytes) > maximum || Number(row.size_bytes) < 1)
      throw codedError('INSPECTION_LIMIT', 'Artifact exceeds the bounded inspection budget.', 413);
    const provider = storage.createLocalStorageProvider();
    const opened = await provider.openVerifiedRead(row.storage_uri, {
      checksumSha256: row.checksum_sha256,
      sizeBytes: Number(row.size_bytes)
    });
    try {
      const bytes = await opened.handle.readFile();
      if (figure) {
        if (group !== undefined)
          throw codedError(
            'INVALID_INPUT',
            'Group filtering is for marker/condition-DE CSVs, not figure bundles.',
            400
          );
        if (!['png', 'svg', 'pdf'].includes(format)) throw codedError('INVALID_INPUT', 'Choose png, svg or pdf.', 400);
        const bundle = JSON.parse(bytes.toString('utf8'));
        if (bundle.schema !== 'cairn.standard-figure.v1')
          throw codedError('INVALID_ARTIFACT', 'Invalid figure bundle.', 409);
        if (table !== undefined) {
          if (typeof table !== 'string' || !/^[a-z_]{1,40}$/.test(table) || !bundle.tables?.[table])
            throw codedError('INVALID_INPUT', 'Choose a named investigation table from the artifact summary.', 400);
          const data = bundle.tables[table];
          if (!Array.isArray(data.columns) || !Array.isArray(data.rows) || data.rows.length > 50000)
            throw codedError('INVALID_ARTIFACT', 'Invalid investigation table.', 409);
          return {
            artifactId,
            table,
            family: 'table',
            columns: data.columns,
            rows: data.rows.slice(offset, offset + limit).map(row => row.map(tableCell)),
            offset,
            limit,
            totalRows: data.rows.length,
            hasMore: offset + limit < data.rows.length
          };
        }
        return {
          artifactId,
          mimeType: { png: 'image/png', svg: 'image/svg+xml', pdf: 'application/pdf' }[format],
          sha256: row.checksum_sha256,
          format,
          provenance: bundle.provenance,
          ...(format === 'png' ? { imageBase64: bundle.png } : { blob: bundle[format] })
        };
      }
      const page = tablePage(bytes.toString('utf8'), row.artifact_type, { offset, limit, group, sort, where });
      return {
        artifactId,
        ...page,
        ...(group === undefined ? {} : { group, offsetBasis: 'matching_group_rows' }),
        rows: page.rows.map(row => row.map(tableCell))
      };
    } finally {
      await opened.handle.close();
    }
  }
  // A completed run that a person made in this project (a job_ id from
  // list_runs): its result's scientific summary, so an agent can read, for
  // example, the cluster sizes of the clustering a study builds on. Its files
  // are not exposed; follow-on studies read them through approved workflows.
  async function inspectHistory(actor, jobId) {
    if (actor.delegation.disclosureProfile !== 'labels')
      throw codedError('DISCLOSURE_DENIED', 'Scientific inspection requires the labels disclosure profile.', 403);
    if (!/^job_[0-9a-f]{24}$/.test(String(jobId))) throw codedError('NOT_FOUND', 'Run not found.', 404);
    const { rows } = await db.query(
      `SELECT j.id, j.job_type, j.status, j.dataset_id, j.analysis_object_id, j.result_analysis_object_id,
              j.created_at, j.completed_at, o.display_name, o.metadata_json
         FROM jobs j LEFT JOIN analysis_objects o ON o.id = j.result_analysis_object_id AND o.project_id = j.project_id
        WHERE j.id = $1 AND j.project_id = $2`,
      [jobId, actor.delegation.projectId]
    );
    const row = rows[0];
    if (!row) throw codedError('NOT_FOUND', 'Run not found.', 404);
    if (row.status !== 'completed' || !row.result_analysis_object_id)
      throw codedError('RESULT_NOT_READY', `This run is ${row.status} and has no saved result to inspect.`, 409);
    const summary = bounded(Object.fromEntries(Object.entries(parseMetadata(row.metadata_json).summary || {})
      .filter(([k]) => SUMMARY_KEYS.has(k))));
    return {
      run: {
        id: row.id, origin: 'project-history', jobType: row.job_type, state: 'completed',
        datasetId: row.dataset_id, analysisObjectId: row.analysis_object_id,
        resultAnalysisObjectId: row.result_analysis_object_id, resultName: row.display_name || null,
        createdAt: row.created_at, completedAt: row.completed_at,
      },
      summary,
      artifacts: [],
      readable: { tables: [], figures: [] },
      note: 'A run a person made. Its summary is readable here; to compute on it, run an approved workflow in a study that builds on it.',
    };
  }
  // The table a ledger entry cites from this run, as CSV text, so the value it
  // quotes can be checked. `file` is the artifact id, a library method's
  // output name, or the stored file name. null when it is not a readable table.
  async function tableForLedger(actor, runId, file) {
    await scope(actor, runId);
    const { rows } = await db.query(
      `SELECT a.id, a.artifact_type, a.mime_type, a.metadata_json, a.storage_uri, a.checksum_sha256, a.size_bytes
         FROM job_artifacts a JOIN agent_runs ar ON ar.job_id = a.job_id
        WHERE ar.id = $1 AND ar.sponsor_user_id = $2 AND a.project_id = $3 AND ar.project_id = $3`,
      [runId, actor.sponsorUserId, actor.delegation.projectId]);
    const name = String(file || '');
    const row = rows.find((r) => {
      const trusted = trustedOutput(r, parseMetadata(r.metadata_json));
      const base = String(r.storage_uri || '').split('/').pop();
      return r.id === name || base === name || (trusted && (trusted.port === name || `trusted-method-${name}` === base));
    });
    if (!row) return null;
    const trusted = trustedOutput(row, parseMetadata(row.metadata_json));
    if (TABLES.has(row.artifact_type)) return { content: await readVerified(row, 64 * 1024 * 1024) };
    if (!trusted || !trusted.table) return null;
    const table = jsonTable((await readVerified(row, 64 * 1024 * 1024)).toString('utf8'));
    const quote = (v) => { const t = String(v); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    return { content: Buffer.from([table.columns, ...table.rows].map((r) => r.map(quote).join(',')).join('\n')) };
  }
  return { inspect, inspectHistory, artifact, tableForLedger };
}
// The PNG of an approved agent run's standard figure, for a person who can read
// the project (the run row and report review show it). Same storage checks as
// agent inspection; the bundle's other formats and provenance stay server-side.
async function readRunFigurePngForHuman(db, actor, projectId, runId) {
  const { READ_ROLES } = require('../policy/agentCapabilities');
  await db.requireProjectRole(actor.userId, projectId, READ_ROLES);
  if (!/^run_[a-f0-9]{24}$/.test(String(runId))) throw codedError('NOT_FOUND', 'Figure not found.', 404);
  const { rows } = await db.query(
    `SELECT a.* FROM job_artifacts a JOIN agent_runs ar ON ar.job_id = a.job_id JOIN jobs j ON j.id = ar.job_id
      WHERE ar.id = $1 AND ar.project_id = $2 AND j.status = 'completed'
        AND a.mime_type = 'application/vnd.cairn.figure+json'
      ORDER BY a.created_at, a.id LIMIT 1`,
    [runId, projectId]
  );
  const row = rows[0];
  if (!row || parseMetadata(row.metadata_json).kind !== 'standard_figure') throw codedError('NOT_FOUND', 'Figure not found.', 404);
  if (Number(row.size_bytes) > 12 * 1024 * 1024 || Number(row.size_bytes) < 1)
    throw codedError('INSPECTION_LIMIT', 'Figure exceeds the preview budget.', 413);
  const opened = await storage.createLocalStorageProvider().openVerifiedRead(row.storage_uri, {
    checksumSha256: row.checksum_sha256,
    sizeBytes: Number(row.size_bytes),
  });
  try {
    const bundle = JSON.parse((await opened.handle.readFile()).toString('utf8'));
    if (bundle.schema !== 'cairn.standard-figure.v1' || typeof bundle.png !== 'string')
      throw codedError('INVALID_ARTIFACT', 'Invalid figure bundle.', 409);
    return Buffer.from(bundle.png, 'base64');
  } finally {
    await opened.handle.close();
  }
}

// A page of an approved agent run's result table (marker genes, enrichment,
// …) for a person who can read the project: the run row's "View table".
async function readRunTableForHuman(db, actor, projectId, runId, { offset = 0, limit = 50, group, sort, where } = {}) {
  const { READ_ROLES } = require('../policy/agentCapabilities');
  await db.requireProjectRole(actor.userId, projectId, READ_ROLES);
  if (!/^run_[a-f0-9]{24}$/.test(String(runId))) throw codedError('NOT_FOUND', 'Table not found.', 404);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000 || !Number.isInteger(limit) || limit < 1 || limit > MAX_TABLE_PAGE)
    throw codedError('INVALID_INPUT', 'Invalid table page.', 400);
  const { rows } = await db.query(
    `SELECT a.* FROM job_artifacts a JOIN agent_runs ar ON ar.job_id = a.job_id JOIN jobs j ON j.id = ar.job_id
      WHERE ar.id = $1 AND ar.project_id = $2 AND j.status = 'completed' AND a.artifact_type = ANY($3::text[])
      ORDER BY a.created_at, a.id LIMIT 1`,
    [runId, projectId, [...TABLES]]
  );
  const row = rows[0];
  if (!row) throw codedError('NOT_FOUND', 'Table not found.', 404);
  if (Number(row.size_bytes) > 64 * 1024 * 1024 || Number(row.size_bytes) < 1)
    throw codedError('INSPECTION_LIMIT', 'The table exceeds the preview budget.', 413);
  const opened = await storage.createLocalStorageProvider().openVerifiedRead(row.storage_uri, {
    checksumSha256: row.checksum_sha256,
    sizeBytes: Number(row.size_bytes),
  });
  try {
    const source = (await opened.handle.readFile()).toString('utf8');
    const page = tablePage(source, row.artifact_type, { offset, limit, group, sort, where });
    return {
      schema: 'cairn.agent-run-table.v1',
      runId,
      type: row.artifact_type,
      groups: tableGroups(source, row.artifact_type),
      ...page,
      rows: page.rows.map(r => r.map(tableCell)),
    };
  } finally {
    await opened.handle.close();
  }
}

module.exports = {
  createRunInspection, readRunFigurePngForHuman, readRunTableForHuman, tablePage, bounded, tableCell, tableGroupFilter,
  trustedOutput, jsonTablePage, coverageWarnings,
};
