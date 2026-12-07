'use strict';

const db = require('./pgDatabase');
const { codedError } = require('./codedError');
const { conditionModelFormula } = require('./conditionModel');

const READ_ROLES = ['owner', 'admin', 'analyst', 'viewer'];
const WRITE_ROLES = ['owner', 'admin', 'analyst'];
const MODALITIES = new Set(['scrna', 'spatial']);
const REPLICATION_UNITS = new Set(['sample', 'donor']);
const CONDITION_MODEL_UNSUPPORTED_MESSAGE = 'Only the sample batch can be added to a comparison model for now. Other covariates and blocking factors are not supported yet.';

function safeText(value, field, maxLength, { required = false } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  const invalidControl = [...text].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
  if ((required && !text) || text.length > maxLength || invalidControl) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', `${field} is invalid.`);
  }
  return text || null;
}

function safeMetadata(value) {
  if (value === undefined || value === null) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Sample metadata must be an object.');
  }
  const json = JSON.stringify(value);
  if (json.length > 10000) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Sample metadata is too large.');
  }
  return JSON.parse(json);
}

function safeDesignColumn(value, field, required = false) {
  const text = safeText(value, field, 64, { required });
  if (text && !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(text)) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', `${field} must be a simple metadata column name.`);
  }
  return text;
}

// The terms a comparison model may carry besides condition. `batch` is the
// biological sample's own batch field; other metadata covariates are not
// modelled yet.
const SUPPORTED_COVARIATES = new Set(['batch']);

function parseCovariates(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 8) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Covariates must be an array of at most 8 metadata column names.');
  }
  const result = value.map((item) => safeDesignColumn(item, 'Covariate', true));
  if (new Set(result).size !== result.length) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Covariates must be unique.');
  }
  return result;
}

function conditionFromRow(row) {
  return row && {
    id: row.id, projectId: row.project_id, name: row.name,
    description: row.description || '', createdByUserId: Number(row.created_by_user_id),
    createdAt: row.created_at,
  };
}

function sampleFromRow(row) {
  return row && {
    id: row.id, projectId: row.project_id, datasetId: row.dataset_id,
    conditionId: row.condition_id, conditionName: row.condition_name || undefined,
    name: row.name, donorCode: row.donor_code, batch: row.batch,
    replicateLabel: row.replicate_label, modality: row.modality,
    organism: row.organism, tissue: row.tissue, platform: row.platform,
    metadata: typeof row.metadata_json === 'string' ? JSON.parse(row.metadata_json) : row.metadata_json || {},
    createdByUserId: Number(row.created_by_user_id), createdAt: row.created_at,
  };
}

function bindingFromRow(row) {
  return row && {
    id: row.id, projectId: row.project_id, analysisObjectId: row.analysis_object_id,
    sampleId: row.sample_id, sampleName: row.sample_name || undefined,
    conditionId: row.condition_id || undefined, conditionName: row.condition_name || undefined,
    cellMetadataColumn: row.cell_metadata_column, cellMetadataValue: row.cell_metadata_value,
    createdByUserId: Number(row.created_by_user_id), createdAt: row.created_at,
  };
}

// The conditions a contrast compares: every level for an overall test,
// reference first; the two conditions for a pairwise one.
function contrastConditionIds(row) {
  const stored = typeof row.condition_ids_json === 'string'
    ? JSON.parse(row.condition_ids_json || '[]') : row.condition_ids_json || [];
  if (row.test_kind === 'overall' && Array.isArray(stored) && stored.length >= 3) return stored;
  return [row.denominator_condition_id, row.numerator_condition_id];
}

const LEGACY_VALIDATION_TEXT = [
  [/^Only two replication units are present in at least one condition.*$/, (unit) => `A condition has only two ${unit}; three or more give more reliable results.`],
  [/^Each condition needs at least two replication units.*$/, (unit) => `Each condition needs at least two ${unit}.`],
];

// Comparisons saved before the wording change keep their old message text in
// the database; show them in the current plain wording.
function plainValidation(validation) {
  if (!validation || typeof validation !== 'object') return validation;
  const rewrite = (list) => Array.isArray(list) ? list.map((text) => {
    if (typeof text !== 'string') return text;
    const unit = /donor/i.test(text) ? 'donors' : 'samples';
    const match = LEGACY_VALIDATION_TEXT.find(([pattern]) => pattern.test(text));
    return match ? match[1](unit) : text;
  }) : list;
  const out = { ...validation };
  if ('warnings' in out) out.warnings = rewrite(out.warnings);
  if ('issues' in out) out.issues = rewrite(out.issues);
  return out;
}

function contrastFromRow(row) {
  return row && {
    id: row.id, projectId: row.project_id, analysisObjectId: row.analysis_object_id,
    name: row.name, numeratorConditionId: row.numerator_condition_id,
    denominatorConditionId: row.denominator_condition_id,
    numeratorConditionName: row.numerator_condition_name || undefined,
    denominatorConditionName: row.denominator_condition_name || undefined,
    unitOfReplication: row.unit_of_replication, paired: row.paired,
    cellTypeColumn: row.cell_type_column,
    blockingFactor: row.blocking_factor,
    covariates: typeof row.covariates_json === 'string' ? JSON.parse(row.covariates_json) : row.covariates_json || [],
    testKind: row.test_kind === 'overall' ? 'overall' : 'pairwise',
    conditionIds: contrastConditionIds(row),
    modelFormula: conditionModelFormula({
      paired: row.paired,
      covariates: typeof row.covariates_json === 'string' ? JSON.parse(row.covariates_json) : row.covariates_json || [],
    }),
    status: row.status,
    validation: plainValidation(typeof row.validation_json === 'string' ? JSON.parse(row.validation_json) : row.validation_json || {}),
    createdByUserId: Number(row.created_by_user_id), createdAt: row.created_at,
  };
}

function validateReplicates(samples, input) {
  const conditionIds = input.testKind === 'overall' && Array.isArray(input.conditionIds)
    ? input.conditionIds
    : [input.denominatorConditionId, input.numeratorConditionId];
  const byCondition = conditionIds.map((id) => samples.filter((sample) => sample.condition_id === id));
  const used = byCondition.flat();
  const unit = input.unitOfReplication;
  const issues = [];
  const warnings = [];

  if (unit === 'donor' && used.some((sample) => !sample.donor_code)) {
    issues.push('Every bound sample requires a donor code for donor-level replication.');
  }
  const unitSets = byCondition.map((group) => new Set(unit === 'donor'
    ? group.map((sample) => sample.donor_code).filter(Boolean)
    : group.map((sample) => sample.id)));

  if (unitSets.some((units) => units.size < 2)) {
    issues.push(`Each condition needs at least two ${unit === 'donor' ? 'donors' : 'samples'}.`);
  } else if (unitSets.some((units) => units.size < 3)) {
    warnings.push(`A condition has only two ${unit === 'donor' ? 'donors' : 'samples'}; three or more give more reliable results.`);
  }

  if (input.paired) {
    if (unit !== 'donor') issues.push('Paired contrasts require donor-level replication.');
    const first = unitSets[0];
    const same = unitSets.every((units) => units.size === first.size && [...units].every((value) => first.has(value)));
    if (!same) {
      issues.push(conditionIds.length > 2
        ? 'Paired contrasts require the same donor codes in every condition.'
        : 'Paired contrasts require the same donor codes in both conditions.');
    }
  } else if (unit === 'donor') {
    const conditionsPerDonor = new Map();
    for (const units of unitSets) {
      for (const value of units) conditionsPerDonor.set(value, (conditionsPerDonor.get(value) || 0) + 1);
    }
    if ([...conditionsPerDonor.values()].some((count) => count > 1)) {
      issues.push('Donors present in more than one condition must use a paired design.');
    }
  }

  if (Array.isArray(input.covariates) && input.covariates.includes('batch')) {
    if (used.some((sample) => !sample.batch)) {
      issues.push('Every sample needs a batch to adjust for batch.');
    } else {
      const batches = new Map();
      for (const sample of used) {
        const seen = batches.get(sample.batch) || new Set();
        seen.add(sample.condition_id);
        batches.set(sample.batch, seen);
      }
      if (batches.size < 2) {
        issues.push('Adjusting for batch needs samples from at least two batches.');
      } else if (![...batches.values()].some((seen) => seen.size > 1)) {
        issues.push('Each batch holds only one condition, so batch and condition cannot be told apart.');
      }
    }
  }

  const reference = byCondition[0];
  const compared = byCondition[byCondition.length - 1];
  return {
    status: issues.length ? 'invalid' : warnings.length ? 'warning' : 'valid',
    issues, warnings,
    counts: {
      numeratorSamples: compared.length, denominatorSamples: reference.length,
      numeratorUnits: unitSets[unitSets.length - 1].size, denominatorUnits: unitSets[0].size,
      ...(conditionIds.length > 2 ? {
        conditions: conditionIds.map((id, index) => ({
          conditionId: id, samples: byCondition[index].length, units: unitSets[index].size,
        })),
      } : {}),
    },
  };
}

async function createCondition(userId, projectId, input = {}) {
  const member = await db.requireProjectRole(userId, projectId, WRITE_ROLES);
  const name = safeText(input.name, 'Condition name', 100, { required: true });
  const description = safeText(input.description, 'Condition description', 1000) || '';
  try {
    const { rows } = await db.query(
      `INSERT INTO study_conditions (id, project_id, name, description, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [db.genId('cond'), String(projectId), name, description, Number(member.userId)]
    );
    return conditionFromRow(rows[0]);
  } catch (error) {
    if (error.code === '23505') throw codedError('EXPERIMENTAL_DESIGN_CONFLICT', 'A condition with this name already exists.');
    throw error;
  }
}

async function listConditions(userId, projectId) {
  await db.requireProjectRole(userId, projectId, READ_ROLES);
  const { rows } = await db.query(
    'SELECT * FROM study_conditions WHERE project_id = $1 ORDER BY lower(name), created_at',
    [String(projectId)]
  );
  return rows.map(conditionFromRow);
}

async function createSample(userId, projectId, input = {}) {
  const member = await db.requireProjectRole(userId, projectId, WRITE_ROLES);
  const name = safeText(input.name, 'Sample name', 120, { required: true });
  const conditionId = safeText(input.conditionId, 'Condition ID', 128, { required: true });
  const modality = safeText(input.modality || 'scrna', 'Modality', 20, { required: true });
  if (!MODALITIES.has(modality)) throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Modality must be scrna or spatial.');
  const condition = await db.query('SELECT id FROM study_conditions WHERE id = $1 AND project_id = $2', [conditionId, String(projectId)]);
  if (!condition.rows[0]) throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Condition not found.');
  const datasetId = input.datasetId == null ? null : safeText(input.datasetId, 'Dataset ID', 128, { required: true });
  if (datasetId) {
    const dataset = await db.query('SELECT id FROM datasets WHERE id = $1 AND project_id = $2', [datasetId, String(projectId)]);
    if (!dataset.rows[0]) throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Dataset not found.');
  }
  const values = [
    db.genId('sample'), String(projectId), datasetId, conditionId, name,
    safeText(input.donorCode, 'Donor code', 120), safeText(input.batch, 'Batch', 120),
    safeText(input.replicateLabel, 'Replicate label', 120), modality,
    safeText(input.organism, 'Organism', 120), safeText(input.tissue, 'Tissue', 120),
    safeText(input.platform, 'Platform', 120), JSON.stringify(safeMetadata(input.metadata)),
    Number(member.userId),
  ];
  try {
    const { rows } = await db.query(
      `INSERT INTO biological_samples
       (id, project_id, dataset_id, condition_id, name, donor_code, batch, replicate_label,
        modality, organism, tissue, platform, metadata_json, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`, values
    );
    return sampleFromRow(rows[0]);
  } catch (error) {
    if (error.code === '23505') throw codedError('EXPERIMENTAL_DESIGN_CONFLICT', 'A sample with this name already exists.');
    throw error;
  }
}

async function listSamples(userId, projectId) {
  await db.requireProjectRole(userId, projectId, READ_ROLES);
  const { rows } = await db.query(
    `SELECT sample.*, condition.name AS condition_name FROM biological_samples sample
     JOIN study_conditions condition ON condition.id = sample.condition_id
     WHERE sample.project_id = $1 ORDER BY lower(sample.name), sample.created_at`,
    [String(projectId)]
  );
  return rows.map(sampleFromRow);
}

async function bindSample(userId, projectId, analysisObjectId, input = {}) {
  const member = await db.requireProjectRole(userId, projectId, WRITE_ROLES);
  const sampleId = safeText(input.sampleId, 'Sample ID', 128, { required: true });
  const column = safeDesignColumn(input.cellMetadataColumn, 'Cell metadata column', true);
  const value = safeText(input.cellMetadataValue, 'Cell metadata value', 200, { required: true });
  const [object, sample] = await Promise.all([
    db.query('SELECT id FROM analysis_objects WHERE id = $1 AND project_id = $2', [String(analysisObjectId), String(projectId)]),
    db.query('SELECT id FROM biological_samples WHERE id = $1 AND project_id = $2', [sampleId, String(projectId)]),
  ]);
  if (!object.rows[0] || !sample.rows[0]) throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Analysis object or sample not found.');
  try {
    const { rows } = await db.query(
      `INSERT INTO analysis_object_sample_bindings
       (id, project_id, analysis_object_id, sample_id, cell_metadata_column, cell_metadata_value, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [db.genId('bind'), String(projectId), String(analysisObjectId), sampleId, column, value, Number(member.userId)]
    );
    return bindingFromRow(rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      const constraint = String(error.constraint || '');
      if (constraint.includes('cell_met')) {
        throw codedError('METADATA_VALUE_ALREADY_BOUND', 'This metadata value is already mapped to a biological sample.');
      }
      if (constraint.includes('sample_id')) {
        throw codedError('SAMPLE_ALREADY_BOUND', 'This biological sample is already mapped to the analysis object.');
      }
      throw codedError('EXPERIMENTAL_DESIGN_CONFLICT', 'This sample or metadata value is already bound to the analysis object.');
    }
    throw error;
  }
}

async function listBindings(userId, projectId, analysisObjectId) {
  await db.requireProjectRole(userId, projectId, READ_ROLES);
  const object = await db.query('SELECT id FROM analysis_objects WHERE id = $1 AND project_id = $2', [String(analysisObjectId), String(projectId)]);
  if (!object.rows[0]) throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Analysis object not found.');
  const { rows } = await db.query(
    `SELECT binding.*, sample.name AS sample_name, sample.condition_id, condition.name AS condition_name
     FROM analysis_object_sample_bindings binding
     JOIN biological_samples sample ON sample.id = binding.sample_id
     JOIN study_conditions condition ON condition.id = sample.condition_id
     WHERE binding.project_id = $1 AND binding.analysis_object_id = $2
     ORDER BY lower(sample.name)`, [String(projectId), String(analysisObjectId)]
  );
  return rows.map(bindingFromRow);
}

async function createContrast(userId, projectId, input = {}) {
  const member = await db.requireProjectRole(userId, projectId, WRITE_ROLES);
  const normalized = {
    name: safeText(input.name, 'Contrast name', 120, { required: true }),
    analysisObjectId: safeText(input.analysisObjectId, 'Analysis object ID', 128, { required: true }),
    numeratorConditionId: safeText(input.numeratorConditionId, 'Numerator condition ID', 128, { required: true }),
    denominatorConditionId: safeText(input.denominatorConditionId, 'Denominator condition ID', 128, { required: true }),
    unitOfReplication: safeText(input.unitOfReplication || 'sample', 'Unit of replication', 20, { required: true }),
    paired: input.paired === true,
    cellTypeColumn: safeDesignColumn(input.cellTypeColumn || 'seurat_clusters', 'Cell type column', true),
    blockingFactor: safeDesignColumn(input.blockingFactor, 'Blocking factor'),
    covariates: parseCovariates(input.covariates),
    testKind: input.testKind === 'overall' ? 'overall' : 'pairwise',
    conditionIds: null,
  };
  if (input.testKind !== undefined && !['pairwise', 'overall'].includes(input.testKind)) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Test must be pairwise or overall.');
  }
  if (normalized.testKind === 'overall') {
    // Every condition is tested at once; the denominator is the reference
    // level and comes first.
    const listed = Array.isArray(input.conditionIds) ? input.conditionIds : [];
    if (listed.length > 32) {
      throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'An overall test can include at most 32 conditions.');
    }
    const others = listed.map((value) => safeText(value, 'Condition ID', 128, { required: true }))
      .filter((id) => id !== normalized.denominatorConditionId);
    normalized.conditionIds = [normalized.denominatorConditionId, ...new Set(others)];
    if (normalized.conditionIds.length < 3) {
      throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'An overall test needs at least three conditions; compare two conditions directly instead.');
    }
    if (!normalized.conditionIds.includes(normalized.numeratorConditionId)) {
      normalized.numeratorConditionId = normalized.conditionIds[1];
    }
  }
  const conditionIds = normalized.conditionIds || [normalized.numeratorConditionId, normalized.denominatorConditionId];
  if (normalized.numeratorConditionId === normalized.denominatorConditionId) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Contrast conditions must be different.');
  }
  if (!REPLICATION_UNITS.has(normalized.unitOfReplication)) {
    throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Unit of replication must be sample or donor.');
  }
  if (normalized.blockingFactor || normalized.covariates.some((name) => !SUPPORTED_COVARIATES.has(name))) {
    throw codedError('UNSUPPORTED_CONDITION_MODEL', CONDITION_MODEL_UNSUPPORTED_MESSAGE);
  }
  const [object, conditions, bound] = await Promise.all([
    db.query('SELECT id FROM analysis_objects WHERE id = $1 AND project_id = $2', [normalized.analysisObjectId, String(projectId)]),
    db.query('SELECT id FROM study_conditions WHERE project_id = $1 AND id = ANY($2::text[])', [String(projectId), conditionIds]),
    db.query(
      `SELECT sample.id, sample.condition_id, sample.donor_code, sample.batch,
              binding.cell_metadata_column, binding.cell_metadata_value
       FROM analysis_object_sample_bindings binding
       JOIN biological_samples sample ON sample.id = binding.sample_id
       WHERE binding.project_id = $1 AND binding.analysis_object_id = $2
         AND sample.condition_id = ANY($3::text[])
       ORDER BY sample.id`,
      [String(projectId), normalized.analysisObjectId, conditionIds]
    ),
  ]);
  if (!object.rows[0] || conditions.rows.length !== conditionIds.length) {
    throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Analysis object or condition not found.');
  }
  const validation = validateReplicates(bound.rows, normalized);
  const id = db.genId('contrast');
  const pool = await db.connect();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO condition_contrasts
       (id, project_id, analysis_object_id, name, numerator_condition_id,
        denominator_condition_id, unit_of_replication, paired, cell_type_column, blocking_factor,
        covariates_json, status, validation_json, created_by_user_id, test_kind, condition_ids_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [id, String(projectId), normalized.analysisObjectId, normalized.name,
        normalized.numeratorConditionId, normalized.denominatorConditionId,
        normalized.unitOfReplication, normalized.paired, normalized.cellTypeColumn, normalized.blockingFactor,
        JSON.stringify(normalized.covariates), validation.status, JSON.stringify(validation),
        Number(member.userId), normalized.testKind, JSON.stringify(normalized.conditionIds || [])]
    );
    for (const sample of bound.rows) {
      await client.query(
        `INSERT INTO condition_contrast_samples
         (contrast_id, sample_id, condition_id, donor_code, cell_metadata_column, cell_metadata_value)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, sample.id, sample.condition_id, sample.donor_code,
          sample.cell_metadata_column, sample.cell_metadata_value]
      );
    }
    await client.query('COMMIT');
    return contrastFromRow(rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') throw codedError('EXPERIMENTAL_DESIGN_CONFLICT', 'A contrast with this name already exists.');
    throw error;
  } finally {
    client.release();
  }
}

// A comparison follows the line of work: it can be pointed at a newer dataset
// as long as every sample it uses is linked there too. Results already run
// stay attached to the dataset they ran on.
async function moveContrast(userId, projectId, contrastId, analysisObjectId) {
  await db.requireProjectRole(userId, projectId, WRITE_ROLES);
  const objectId = safeText(analysisObjectId, 'Analysis object ID', 128, { required: true });
  const pool = await db.connect();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const contrast = await client.query(
      'SELECT id FROM condition_contrasts WHERE id = $1 AND project_id = $2 FOR UPDATE',
      [String(contrastId), String(projectId)]
    );
    const object = await client.query(
      'SELECT id FROM analysis_objects WHERE id = $1 AND project_id = $2', [objectId, String(projectId)]
    );
    if (!contrast.rows[0] || !object.rows[0]) {
      throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Comparison or dataset not found.');
    }
    const { rows: samples } = await client.query(
      `SELECT snapshot.sample_id, binding.cell_metadata_column, binding.cell_metadata_value
       FROM condition_contrast_samples snapshot
       LEFT JOIN analysis_object_sample_bindings binding
         ON binding.sample_id = snapshot.sample_id AND binding.analysis_object_id = $2
       WHERE snapshot.contrast_id = $1`,
      [String(contrastId), objectId]
    );
    if (samples.some((row) => !row.cell_metadata_column)) {
      throw codedError('INVALID_EXPERIMENTAL_DESIGN', 'Some samples in this comparison are not linked to that dataset.');
    }
    for (const row of samples) {
      await client.query(
        `UPDATE condition_contrast_samples SET cell_metadata_column = $3, cell_metadata_value = $4
         WHERE contrast_id = $1 AND sample_id = $2`,
        [String(contrastId), row.sample_id, row.cell_metadata_column, row.cell_metadata_value]
      );
    }
    await client.query('UPDATE condition_contrasts SET analysis_object_id = $1 WHERE id = $2', [objectId, String(contrastId)]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return (await listContrasts(userId, projectId)).find((item) => item.id === String(contrastId));
}

async function listContrasts(userId, projectId) {
  await db.requireProjectRole(userId, projectId, READ_ROLES);
  const { rows } = await db.query(
    `SELECT contrast.*, numerator.name AS numerator_condition_name,
            denominator.name AS denominator_condition_name
     FROM condition_contrasts contrast
     JOIN study_conditions numerator ON numerator.id = contrast.numerator_condition_id
     JOIN study_conditions denominator ON denominator.id = contrast.denominator_condition_id
     WHERE contrast.project_id = $1 ORDER BY contrast.created_at DESC`, [String(projectId)]
  );
  return rows.map(contrastFromRow);
}

// Removes a condition that no sample or saved comparison uses. Saved
// comparisons are immutable snapshots, so anything they name stays.
async function deleteCondition(userId, projectId, conditionId) {
  await db.requireProjectRole(userId, projectId, WRITE_ROLES);
  const id = safeText(conditionId, 'Condition ID', 128, { required: true });
  const pool = await db.connect();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT id FROM study_conditions WHERE id = $1 AND project_id = $2 FOR UPDATE', [id, String(projectId)]
    );
    if (!found.rows[0]) throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Condition not found.');
    const samples = await client.query('SELECT count(*)::int AS n FROM biological_samples WHERE condition_id = $1', [id]);
    if (samples.rows[0].n > 0) {
      throw codedError('EXPERIMENTAL_DESIGN_CONFLICT', 'Remove or move the samples in this condition first.');
    }
    const contrasts = await client.query(
      `SELECT 1 FROM condition_contrasts WHERE project_id = $2
         AND (numerator_condition_id = $1 OR denominator_condition_id = $1 OR condition_ids_json LIKE $3)
       UNION ALL SELECT 1 FROM condition_contrast_samples WHERE condition_id = $1 LIMIT 1`,
      [id, String(projectId), `%${JSON.stringify(id)}%`]
    );
    if (contrasts.rows[0]) {
      throw codedError('EXPERIMENTAL_DESIGN_CONFLICT', 'A saved comparison uses this condition, so it is kept.');
    }
    await client.query('DELETE FROM study_conditions WHERE id = $1', [id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return { id, deleted: true };
}

// Removes a sample and its links to datasets, unless a saved comparison
// includes it.
async function deleteSample(userId, projectId, sampleId) {
  await db.requireProjectRole(userId, projectId, WRITE_ROLES);
  const id = safeText(sampleId, 'Sample ID', 128, { required: true });
  const pool = await db.connect();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT id FROM biological_samples WHERE id = $1 AND project_id = $2 FOR UPDATE', [id, String(projectId)]
    );
    if (!found.rows[0]) throw codedError('EXPERIMENTAL_DESIGN_NOT_FOUND', 'Sample not found.');
    const used = await client.query('SELECT 1 FROM condition_contrast_samples WHERE sample_id = $1 LIMIT 1', [id]);
    if (used.rows[0]) {
      throw codedError('EXPERIMENTAL_DESIGN_CONFLICT', 'A saved comparison includes this sample, so it is kept.');
    }
    await client.query('DELETE FROM analysis_object_sample_bindings WHERE sample_id = $1', [id]);
    await client.query('DELETE FROM biological_samples WHERE id = $1', [id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return { id, deleted: true };
}

module.exports = {
  createCondition, listConditions, deleteCondition, createSample, listSamples, deleteSample, bindSample,
  listBindings, createContrast, listContrasts, moveContrast, validateReplicates,
  conditionFromRow, sampleFromRow, bindingFromRow, contrastFromRow,
  CONDITION_MODEL_UNSUPPORTED_MESSAGE, conditionModelFormula,
};
