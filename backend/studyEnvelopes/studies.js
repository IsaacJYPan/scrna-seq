'use strict';

// Study envelopes (docs/spec.md 8.2): the finite space an agent may work in.
// A person fixes the exact input versions, the approved release, the parameter
// values the agent may choose between, a trial limit, and a compute budget.
// Any parameter not listed as a variation is fixed. Content is immutable.

const crypto = require('crypto');
const { openDevelopment } = require('../openDevelopment');
const { READ_ROLES, WRITE_ROLES, codedError } = require('../policy/agentCapabilities');
const { recordAutomationEvent } = require('../automation/automationAudit');
const { canonicalJson, validateScalar, RESULT_ARTIFACT_TYPES } = require('../workflowTrust/catalog');
const { boundedSummary, parseMetadata } = require('../resourceAdmission/summaries');
const { slurmConfig } = require('../executors/slurm');

const MAX_INPUTS = 48;
const SLURM_JOB_TYPES = ['seurat.pipeline.v1', 'seurat.multisample.v1', 'deg.find_markers.v1', 'enrichment.gsea.v1', 'cellchat.infer.v1', 'condition.pseudobulk_de.v1'];
const MULTI_SAMPLE_JOB_TYPE = 'seurat.multisample.v1';
const MAX_VALUES_PER_VARIATION = 10;
const MAX_VARIED_PARAMETERS = 6;
const DATASET_ID = /^ds_[A-Za-z0-9]+$/;
const STUDY_ID = /^study_[0-9a-f]{24}$/;
const ANALYSIS_OBJECT_ID = /^ao_[0-9a-f]{24}$/;
// Built-in pipelines a person runs themselves whose results can feed a study.
const OWN_SOURCE_JOB_TYPES = ['seurat.pipeline.v1', 'seurat.multisample.v1', 'spatial.seurat.v1'];
// A version a person saved from the live session (after labelling clusters, say)
// builds on like the pipeline result it descends from.
const SAVED_VERSION_JOB_TYPE = 'checkpoint.save.v1';

function ownSourceJobTypes(inputSpec, releases) {
  const keys = inputSpec.fromReleases || (Array.isArray(inputSpec.fromRelease) ? inputSpec.fromRelease : [inputSpec.fromRelease]);
  return keys.map((key) => releases.find((r) => r.key === key)?.jobType).filter((type) => OWN_SOURCE_JOB_TYPES.includes(type));
}

function requireHuman(actor) {
  if (actor?.kind !== 'human') throw codedError('HUMAN_ACTOR_REQUIRED', 'This operation requires a signed-in person.', 403);
}

function intInRange(value, field, min, max, fallback) {
  const n = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw codedError('INVALID_INPUT', `${field} must be an integer from ${min} to ${max}.`, 400);
  }
  return n;
}

function scalar(value) {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

// A study runs on its own release, or on the release its approval was carried
// to when a server update left the method unchanged (approvals.js).
const RELEASE_JOIN = `LEFT JOIN workflow_releases wr ON wr.id = se.release_id
  LEFT JOIN workflow_approvals wa ON wa.id = se.approval_id AND wa.revoked_at IS NULL
  LEFT JOIN LATERAL (
    SELECT wa2.release_id FROM workflow_approvals wa2 JOIN workflow_releases wr2 ON wr2.id = wa2.release_id
     WHERE wa.id IS NOT NULL AND wa2.project_id = wa.project_id
       AND COALESCE(wa2.origin_approval_id, wa2.id) = COALESCE(wa.origin_approval_id, wa.id)
       AND wa2.revoked_at IS NULL AND wr2.status = 'current' AND wa2.release_digest = wr2.digest
     ORDER BY wa2.created_at DESC LIMIT 1
  ) cur ON true`;
const RELEASE_STATE = `wr.release_key, cur.release_id AS current_release_id, (cur.release_id IS NOT NULL) AS release_runnable`;

// The cell metadata columns recorded for a saved analysis: by the built-in
// pipelines in their summary, by library methods next to it.
function cellMetadataOf(metadataJson) {
  const metadata = parseMetadata(metadataJson) || {};
  const columns = metadata.cellMetadata || metadata.summary?.cellMetadata;
  return Array.isArray(columns) ? columns : [];
}

function publicStudy(row, trials = null) {
  return {
    id: row.id,
    projectId: row.project_id,
    createdByUserId: Number(row.created_by_user_id),
    name: row.name,
    objective: row.objective,
    releaseId: row.release_id,
    // The release runs use now: releaseId, or a newer release of the same
    // method its approval was carried to after a server update.
    ...(row.current_release_id ? { currentReleaseId: row.current_release_id } : {}),
    approvalId: row.approval_id,
    inputs: row.inputs_json,
    fixedParameters: row.protected_json,
    variations: row.variations_json,
    maxTrials: row.max_trials,
    maxOutstandingRuns: row.max_outstanding_runs,
    maxCpuSeconds: Number(row.max_cpu_seconds),
    executionTarget: row.execution_target || 'local',
    sourceStudyId: row.source_study_id || null,
    // Kept when the release is later superseded, so follow-on studies can
    // still find the accepted result of an older study.
    releaseKey: row.release_key || null,
    // Whether runs can be planned in it now: its exact release must still be
    // current and approved. A code or runtime update supersedes releases.
    ...(row.release_runnable == null ? {} : {
      runnable: row.release_runnable === true,
      ...(row.release_runnable === true ? {} : {
        notRunnableReason: 'The release this study pins is no longer approved (the workflow or its runtime changed). Your sponsor can recreate the study on the current release.',
      }),
    }),
    selectionRule: row.selection_rule_json || null,
    status: row.status,
    closedAt: row.closed_at,
    acceptedRunId: row.accepted_run_id,
    acceptedVersion: row.accepted_version,
    createdAt: row.created_at,
    ...(trials ? { trials } : {}),
  };
}

// The trial a study's declared selection rule recommends among finished
// trials (ties go to the earliest trial). A recommendation only: acceptance is
// always a separate human decision.
function selectByRule(rule, trials) {
  if (!rule || !rule.metric) return null;
  let best = null;
  for (const trial of trials) {
    const value = trial.summary?.[rule.metric];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (!best || (rule.goal === 'min' ? value < best.value : value > best.value)) {
      best = { runId: trial.runId, trialNumber: trial.trialNumber, value };
    }
  }
  return best ? { rule, ...best } : { rule, runId: null, reason: 'No finished trial reports this metric yet.' };
}

const MAX_CHECKED_COMBINATIONS = 200;

// Each value a study allows must run in at least one combination with the
// fixed settings; otherwise an agent can choose it and every plan is refused.
// A gene panel the agent chooses ('*') is left to the release default here.
function checkCombinations(release, fixed, variations) {
  if (typeof release.validateParameters !== 'function') return;
  const schema = release.definition.parameterSchema;
  const axes = Object.entries(variations).map(([key, values]) => [key,
    values.filter((v) => !(v === '*' && schema[key]?.type === 'geneList'))]);
  const total = axes.reduce((n, [, values]) => n * Math.max(values.length, 1), 1);
  if (total > MAX_CHECKED_COMBINATIONS) return;
  let combos = [{}];
  for (const [key, values] of axes) {
    if (!values.length) continue;
    combos = combos.flatMap((combo) => values.map((value) => ({ ...combo, [key]: value })));
  }
  const works = new Set();
  let firstError = null;
  for (const combo of combos) {
    try {
      release.validateParameters({ ...fixed, ...combo });
      for (const [key, value] of Object.entries(combo)) works.add(`${key}=${JSON.stringify(value)}`);
      works.add('');
    } catch (error) {
      if (!firstError) firstError = { combo, message: error.message };
    }
  }
  if (!firstError) return;
  if (!works.has('')) {
    throw codedError('INVALID_INPUT', `These settings can never run: ${String(firstError.message).slice(0, 200)}`, 400);
  }
  for (const [key, values] of axes) {
    for (const value of values) {
      if (works.has(`${key}=${JSON.stringify(value)}`)) continue;
      let reason = '';
      for (const combo of combos) {
        if (combo[key] !== value) continue;
        try { release.validateParameters({ ...fixed, ...combo }); } catch (error) { reason = error.message; break; }
      }
      throw codedError('INVALID_INPUT',
        `${key} '${String(value).slice(0, 64)}' can never run with the fixed settings: ${String(reason).slice(0, 200)} Remove it or change what is fixed.`, 400);
    }
  }
}

function createStudyService({ db, withTransaction, approvals }) {
  // People create studies. In open development mode an agent may create one
  // in its own project too; the study belongs to its sponsor (who owns the
  // inputs and results) and the audit records the agent.
  async function create(caller, projectId, body = {}) {
    const byAgent = caller?.kind === 'agent';
    if (byAgent) {
      if (!openDevelopment()) throw codedError('HUMAN_ACTOR_REQUIRED', 'Only a person can create a study.', 403);
      if (String(projectId) !== caller.delegation.projectId) throw codedError('SCOPE_DENIED', 'Not this agent\'s project.', 403);
    } else {
      requireHuman(caller);
    }
    const actor = byAgent ? { kind: 'human', userId: caller.sponsorUserId } : caller;
    const allowed = ['name', 'objective', 'releaseId', 'datasetIds', 'fixedParameters', 'variations',
      'maxTrials', 'maxOutstandingRuns', 'maxCpuSeconds', 'executionTarget', 'sourceStudyId', 'sourceAnalysisObjectId', 'selectionRule'];
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw codedError('INVALID_INPUT', 'A JSON object is required.', 400);
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) throw codedError('UNKNOWN_FIELD', `Unknown field: ${key.slice(0, 64)}.`, 400);
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 200) throw codedError('INVALID_INPUT', 'name must be 1-200 characters.', 400);
    const objective = body.objective === undefined ? '' : String(body.objective).slice(0, 4000);
    const releases = await approvals.ensureCatalog();
    await approvals.ensureOpenApprovals?.(projectId);
    const release = releases.find((r) => r.id === body.releaseId || (byAgent && r.key === body.releaseId));
    if (!release) throw codedError('NOT_FOUND', 'Workflow release not found.', 404);
    const schema = release.definition.parameterSchema;

    const fixed = body.fixedParameters === undefined ? {} : body.fixedParameters;
    const variations = body.variations === undefined ? {} : body.variations;
    for (const [label, obj] of [['fixedParameters', fixed], ['variations', variations]]) {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw codedError('INVALID_INPUT', `${label} must be an object.`, 400);
      for (const key of Object.keys(obj)) {
        if (!Object.prototype.hasOwnProperty.call(schema, key)) {
          throw codedError('UNKNOWN_PARAMETER', `Unknown parameter '${key.slice(0, 64)}'.`, 400);
        }
      }
    }
    // Design parameters (batch/sample/condition columns, gene lists, label
    // maps) define the scientific question. A person fixes them; an agent may
    // only search tuning and display parameters (docs/spec.md 8.2).
    for (const key of Object.keys(variations)) {
      if (schema[key]?.role === 'design') {
        throw codedError('PROTECTED_PARAMETER', `'${key.slice(0, 64)}' is a study design choice and must be fixed, not varied.`, 400);
      }
    }
    if (Object.keys(variations).length > MAX_VARIED_PARAMETERS) {
      throw codedError('INVALID_INPUT', `At most ${MAX_VARIED_PARAMETERS} parameters may vary.`, 400);
    }
    for (const [key, values] of Object.entries(variations)) {
      if (Object.prototype.hasOwnProperty.call(fixed, key)) {
        throw codedError('INVALID_INPUT', `'${key}' cannot be both fixed and varied.`, 400);
      }
      if (!Array.isArray(values) || values.length < 1 || values.length > MAX_VALUES_PER_VARIATION || !values.every(scalar)) {
        throw codedError('INVALID_INPUT', `Variation '${key}' needs 1-${MAX_VALUES_PER_VARIATION} plain values.`, 400);
      }
      if (new Set(values.map((v) => JSON.stringify(v))).size !== values.length) {
        throw codedError('INVALID_INPUT', `Variation '${key}' has duplicate values.`, 400);
      }
    }
    // Every fixed value and every allowed alternative must be individually
    // valid. Cross-parameter constraints are checked for each plan.
    try {
      for (const [key, value] of Object.entries(fixed)) validateScalar(schema, key, value);
      for (const [key, values] of Object.entries(variations)) {
        for (const value of values) {
          // '*' lets an agent choose a display gene panel. Groupings, population
          // labels and contrasts are design choices a person fixes (Q1).
          if (value === '*' && schema[key].type === 'geneList') continue;
          validateScalar(schema, key, value);
        }
      }
    } catch (error) {
      throw codedError('INVALID_PARAMETER', error.message, 400);
    }
    checkCombinations(release, fixed, variations);

    const inputSpec = release.definition.inputs[0];
    const composed = inputSpec.kind === 'analysis_object';
    if (composed && body.datasetIds !== undefined) {
      throw codedError('INVALID_INPUT', 'This workflow runs on an earlier result; give sourceStudyId or sourceAnalysisObjectId, not datasetIds.', 400);
    }
    if (!composed && (body.sourceStudyId !== undefined || body.sourceAnalysisObjectId !== undefined)) {
      throw codedError('INVALID_INPUT', 'This workflow takes datasets as input; a source result is not allowed.', 400);
    }
    if (composed && (body.sourceStudyId === undefined) === (body.sourceAnalysisObjectId === undefined)) {
      throw codedError('INVALID_INPUT', 'Give exactly one of sourceStudyId (an accepted study result) or sourceAnalysisObjectId (your own saved result).', 400);
    }
    const datasetIds = composed ? [] : body.datasetIds;
    if (!composed && (!Array.isArray(datasetIds) || datasetIds.length < 1 || datasetIds.length > MAX_INPUTS
        || !datasetIds.every((id) => typeof id === 'string' && DATASET_ID.test(id))
        || new Set(datasetIds).size !== datasetIds.length)) {
      throw codedError('INVALID_INPUT', `datasetIds must list 1-${MAX_INPUTS} distinct datasets.`, 400);
    }
    // A sample sheet must name exactly the pinned datasets, primary first.
    if (release.jobType === MULTI_SAMPLE_JOB_TYPE) {
      const sheet = fixed.samples;
      if (!Array.isArray(sheet)) {
        throw codedError('INVALID_INPUT', 'Fix a sample sheet (fixedParameters.samples) for a multi-sample study.', 400);
      }
      const sheetIds = sheet.map((sample) => sample && sample.datasetId);
      if (sheetIds.length !== datasetIds.length || sheetIds.some((id) => !datasetIds.includes(id))) {
        throw codedError('INVALID_INPUT', 'The sample sheet must list exactly the study datasets.', 400);
      }
    }
    const executionTarget = body.executionTarget === undefined ? 'local' : body.executionTarget;
    if (!['local', 'slurm'].includes(executionTarget)) throw codedError('INVALID_INPUT', 'executionTarget must be local or slurm.', 400);
    if (executionTarget === 'slurm' && !SLURM_JOB_TYPES.includes(release.jobType)) {
      throw codedError('INVALID_INPUT', 'This workflow cannot run on the Slurm target yet.', 400);
    }
    if (executionTarget === 'slurm' && !slurmConfig().enabled) {
      throw codedError('TARGET_UNAVAILABLE', 'The Slurm target is not configured for this installation.', 409);
    }
    let selectionRule = null;
    if (body.selectionRule !== undefined && body.selectionRule !== null) {
      const rule = body.selectionRule;
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)
          || Object.keys(rule).some((k) => !['metric', 'goal'].includes(k))
          || typeof rule.metric !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(rule.metric)
          || !['max', 'min'].includes(rule.goal)) {
        throw codedError('INVALID_INPUT', 'selectionRule must be { metric: <summary field>, goal: "max" or "min" }.', 400);
      }
      // Only metrics the release declares, and never an inferential one: ranking
      // trials by significance would reward trying analyses until one "works".
      const declared = (release.definition.selectableMetrics || []).find((m) => m.key === rule.metric);
      if (!declared) {
        throw codedError('INVALID_INPUT', `'${rule.metric}' is not a metric this workflow declares for selection.`, 400);
      }
      if (declared.kind === 'inferential') {
        throw codedError(
          'INVALID_INPUT',
          `'${rule.metric}' is an inferential result; trials cannot be selected by it. Choose a descriptive or quality metric.`,
          400
        );
      }
      selectionRule = { metric: rule.metric, goal: rule.goal };
    }
    const maxTrials = intInRange(body.maxTrials, 'maxTrials', 1, 100, 4);
    const maxOutstandingRuns = intInRange(body.maxOutstandingRuns, 'maxOutstandingRuns', 1, 10, 1);
    const maxCpuSeconds = intInRange(body.maxCpuSeconds, 'maxCpuSeconds', 1, 100000000,
      maxTrials * release.definition.resources.cpus * release.definition.resources.maxWallSeconds);

    await db.requireProjectRole(actor.userId, projectId, WRITE_ROLES);
    const { rows: approvalRows } = await db.query(
      `SELECT wa.id FROM workflow_approvals wa JOIN workflow_releases wr ON wr.id = wa.release_id
        WHERE wa.project_id = $1 AND wa.release_id = $2 AND wa.revoked_at IS NULL AND wr.status = 'current'`,
      [String(projectId), release.id]
    );
    if (!approvalRows[0]) throw codedError('RELEASE_NOT_APPROVED', 'This release is not approved for this project.', 409);

    // Pin exact input versions. Each study gets its own dataset input object so
    // agent runs never reuse a person's working analysis objects.
    const inputs = [];
    for (const datasetId of datasetIds) {
      const { rows } = await db.query('SELECT * FROM datasets WHERE id = $1 AND project_id = $2', [datasetId, String(projectId)]);
      const dataset = rows[0];
      if (!dataset) throw codedError('DATASET_NOT_FOUND', 'Dataset not found.', 404);
      const fileTypes = release.definition.inputs[0].fileTypes;
      if (!fileTypes.includes(dataset.file_type) || dataset.upload_status !== 'uploaded' || dataset.validation_status === 'invalid') {
        throw codedError(
          'INPUT_NOT_APPLICABLE',
          `Dataset ${datasetId} is not a ready ${fileTypes.join('/')} input for this workflow.`,
          400
        );
      }
      if (!/^[0-9a-f]{64}$/.test(String(dataset.sha256 || ''))) {
        throw codedError('INPUT_NOT_PINNED', `Dataset ${datasetId} has no recorded checksum, so its exact version cannot be pinned.`, 400);
      }
      const object = await rawInputObject(actor, projectId, dataset);
      inputs.push({ datasetId, datasetSha256: dataset.sha256, analysisObjectId: object.id });
    }

    let sourceStudyId = null;
    if (composed && body.sourceAnalysisObjectId !== undefined) {
      inputs.push(await ownSource(actor, projectId, body.sourceAnalysisObjectId, inputSpec, releases));
    } else if (composed) {
      const source = await acceptedSource(actor, projectId, body.sourceStudyId, inputSpec, releases);
      sourceStudyId = source.studyId;
      inputs.push(source.input);
    }

    return withTransaction(async (client) => {
      const id = `study_${crypto.randomBytes(12).toString('hex')}`;
      const { rows } = await client.query(
        `INSERT INTO study_envelopes
           (id, project_id, created_by_user_id, name, objective, release_id, approval_id, inputs_json, protected_json,
            variations_json, max_trials, max_outstanding_runs, max_cpu_seconds, execution_target, source_study_id,
            selection_rule_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11, $12, $13, $14, $15, $16::jsonb) RETURNING *`,
        [id, String(projectId), actor.userId, name, objective, release.id, approvalRows[0].id, JSON.stringify(inputs),
          canonicalJson(fixed), canonicalJson(variations), maxTrials, maxOutstandingRuns, maxCpuSeconds, executionTarget,
          sourceStudyId, selectionRule ? canonicalJson(selectionRule) : null]
      );
      await recordAutomationEvent(client, {
        projectId, actor: caller, action: 'study.created', decision: 'allowed', targetType: 'study', targetId: id,
      });
      return publicStudy(rows[0]);
    });
  }

  // Composition (spec 8.3): a follow-on study binds the exact result a person
  // accepted in a source study of the release this one declares as its input.
  // The binding is fixed at creation; accepting a different result later does
  // not change what this study runs on.
  // The unanalysed file as an analysis object. One per dataset and person is
  // enough: reuse an existing one (from the pipeline page or an earlier study)
  // so the project list does not fill with copies of the same file.
  async function rawInputObject(actor, projectId, dataset) {
    const { rows } = await db.query(
      `SELECT id, metadata_json FROM analysis_objects
        WHERE project_id = $1 AND dataset_id = $2 AND owner_user_id = $3 AND parent_object_id IS NULL AND object_type = 'matrix'
        ORDER BY created_at, id LIMIT 20`,
      [String(projectId), dataset.id, actor.userId]);
    const existing = rows.find((row) => {
      const metadata = parseMetadata(row.metadata_json) || {};
      return metadata.source === 'dataset' && metadata.scientific_output === false && metadata.datasetId === dataset.id;
    });
    if (existing) return { id: existing.id };
    return db.createProjectAnalysisObject(actor.userId, projectId, {
      datasetId: dataset.id, objectType: 'matrix',
      // People recognise the file they uploaded, not its id.
      displayName: String(dataset.original_filename || '').trim().slice(0, 120) || dataset.id,
      metadata: { source: 'dataset', datasetId: dataset.id, fileType: dataset.file_type, scientific_output: false, studyInput: true },
    });
  }

  async function acceptedSource(actor, projectId, sourceStudyId, inputSpec, releases) {
    if (typeof sourceStudyId !== 'string' || !STUDY_ID.test(sourceStudyId)) {
      throw codedError('INVALID_INPUT', 'sourceStudyId must name a study.', 400);
    }
    const { rows } = await db.query(
      `SELECT se.*, j.result_analysis_object_id, j.dataset_id, ep.canonical_json
         FROM study_envelopes se
         LEFT JOIN agent_runs ar ON ar.id = se.accepted_run_id
         LEFT JOIN jobs j ON j.id = ar.job_id
         LEFT JOIN execution_plans ep ON ep.id = ar.plan_id
        WHERE se.id = $1 AND se.project_id = $2`,
      [sourceStudyId, String(projectId)]
    );
    const source = rows[0];
    if (!source) throw codedError('NOT_FOUND', 'Source study not found.', 404);
    const { rows: rel } = await db.query('SELECT release_key FROM workflow_releases WHERE id = $1', [source.release_id]);
    const allowedSources = inputSpec.fromReleases;
    if (!allowedSources.includes(rel[0]?.release_key)) {
      const wanted = allowedSources.map((key) => releases.find((r) => r.key === key)?.definition.title || key);
      throw codedError('INPUT_NOT_APPLICABLE', `The source study must run one of: ${wanted.join('; ')}.`.slice(0, 600), 400);
    }
    if (!source.accepted_run_id || !source.result_analysis_object_id) {
      throw codedError('SOURCE_NOT_ACCEPTED', 'Accept a result in the source study first.', 409);
    }
    const { rows: objects } = await db.query(
      'SELECT id, owner_user_id FROM analysis_objects WHERE id = $1 AND project_id = $2',
      [source.result_analysis_object_id, String(projectId)]
    );
    if (!objects[0]) throw codedError('INPUT_CHANGED', 'The accepted result is no longer available.', 409);
    // Runs execute as the study creator, who must own the result being read.
    if (String(objects[0].owner_user_id) !== String(actor.userId)) {
      throw codedError('INPUT_NOT_APPLICABLE', 'You can only build on accepted results of studies you created.', 403);
    }
    const plan = JSON.parse(source.canonical_json);
    if (
      inputSpec.requiresStage &&
      ['qc', 'normalize', 'pca', 'cluster', 'umap'].indexOf(plan.parameters.stopAfter || 'umap') < 3
    )
      throw codedError('INPUT_NOT_APPLICABLE', 'This workflow requires a completed clustering checkpoint.', 400);
    return {
      studyId: source.id,
      input: {
        datasetId: plan.inputs.datasetId,
        datasetSha256: plan.inputs.datasetSha256,
        analysisObjectId: source.result_analysis_object_id,
        sourceStudyId: source.id,
        sourceRunId: source.accepted_run_id,
        sourceAcceptedVersion: source.accepted_version,
      },
    };
  }

  // A person's own saved result from a built-in pipeline they ran themselves
  // (not through an agent). They chose to build on it, so it is pinned the
  // same way an accepted study result is: exact object, exact dataset version.
  async function ownSource(actor, projectId, objectId, inputSpec, releases) {
    if (typeof objectId !== 'string' || !ANALYSIS_OBJECT_ID.test(objectId)) {
      throw codedError('INVALID_INPUT', 'sourceAnalysisObjectId must name a saved result.', 400);
    }
    const allowedJobTypes = ownSourceJobTypes(inputSpec, releases);
    const { rows } = await db.query(
      `SELECT ao.id, ao.owner_user_id, j.id AS job_id, j.job_type, j.parameters_json,
              COALESCE(j.dataset_id, ao.dataset_id) AS dataset_id, d.sha256
         FROM analysis_objects ao
         JOIN jobs j ON j.result_analysis_object_id = ao.id AND j.project_id = ao.project_id AND j.status = 'completed'
         -- A save job names no dataset; the version it saved does.
         LEFT JOIN datasets d ON d.id = COALESCE(j.dataset_id, ao.dataset_id) AND d.project_id = ao.project_id
        WHERE ao.id = $1 AND ao.project_id = $2
        ORDER BY j.completed_at DESC LIMIT 1`,
      [objectId, String(projectId)]
    );
    const row = rows[0];
    if (!row) throw codedError('NOT_FOUND', 'Saved result not found.', 404);
    if (String(row.owner_user_id) !== String(actor.userId)) {
      throw codedError('INPUT_NOT_APPLICABLE', 'You can only build on saved results you own.', 403);
    }
    // The saved version itself is what gets pinned; its kind and stage are
    // those of the pipeline result it was saved from.
    const origin = row.job_type === SAVED_VERSION_JOB_TYPE ? await pipelineOrigin(projectId, row.id) : row;
    if (!origin || !allowedJobTypes.includes(origin.job_type)) {
      throw codedError('INPUT_NOT_APPLICABLE', 'This workflow cannot build on that kind of result.', 400);
    }
    const parameters = parseMetadata(origin.parameters_json) || {};
    if (inputSpec.requiresStage && ['qc', 'normalize', 'pca', 'cluster', 'umap'].indexOf(parameters.stopAfter || 'umap') < 3) {
      throw codedError('INPUT_NOT_APPLICABLE', 'This workflow requires a completed clustering checkpoint.', 400);
    }
    if (!row.dataset_id || !/^[0-9a-f]{64}$/.test(String(row.sha256 || ''))) {
      throw codedError('INPUT_NOT_PINNED', 'The dataset behind this result has no recorded checksum, so its exact version cannot be pinned.', 400);
    }
    return { datasetId: row.dataset_id, datasetSha256: row.sha256, analysisObjectId: row.id, sourceJobId: row.job_id };
  }

  // The nearest result up a saved version's parent chain that one of the
  // built-in pipelines produced.
  async function pipelineOrigin(projectId, objectId) {
    const { rows } = await db.query(
      `WITH RECURSIVE chain(id, parent_object_id, depth) AS (
         SELECT id, parent_object_id, 0 FROM analysis_objects WHERE id = $1 AND project_id = $2
         UNION ALL
         SELECT ao.id, ao.parent_object_id, chain.depth + 1
           FROM analysis_objects ao JOIN chain ON ao.id = chain.parent_object_id
          WHERE ao.project_id = $2 AND chain.depth < 64
       )
       SELECT j.job_type, j.parameters_json
         FROM chain
         JOIN jobs j ON j.result_analysis_object_id = chain.id AND j.project_id = $2 AND j.status = 'completed'
        WHERE j.job_type = ANY($3::text[])
        ORDER BY chain.depth, j.completed_at DESC LIMIT 1`,
      [objectId, String(projectId), OWN_SOURCE_JOB_TYPES]
    );
    return rows[0] || null;
  }

  // Results a person may build a follow-on study on without an agent study:
  // their own completed runs of the built-in pipelines, and versions they saved
  // from the live session on top of one.
  async function ownResults(actor, projectId) {
    const { rows } = await db.query(
      `SELECT DISTINCT ON (ao.id) ao.id, ao.display_name, ao.created_at, ao.metadata_json, j.job_type, j.parameters_json,
              d.original_filename
         FROM analysis_objects ao
         JOIN jobs j ON j.result_analysis_object_id = ao.id AND j.project_id = ao.project_id AND j.status = 'completed'
         LEFT JOIN datasets d ON d.id = j.dataset_id AND d.project_id = ao.project_id
        WHERE ao.project_id = $1 AND ao.owner_user_id = $2 AND j.job_type = ANY($3::text[])
          -- Agent trial outputs are offered through their study once a person accepts one.
          AND NOT EXISTS (SELECT 1 FROM agent_runs ar WHERE ar.job_id = j.id)
        ORDER BY ao.id, j.completed_at DESC`,
      [String(projectId), actor.userId, [...OWN_SOURCE_JOB_TYPES, SAVED_VERSION_JOB_TYPE]]
    );
    const recent = rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 50);
    const results = [];
    for (const row of recent) {
      const saved = row.job_type === SAVED_VERSION_JOB_TYPE;
      const origin = saved ? await pipelineOrigin(projectId, row.id) : row;
      if (!origin) continue;
      const parameters = parseMetadata(origin.parameters_json) || {};
      results.push({
        analysisObjectId: row.id,
        name: row.display_name,
        // A multi-sample result's name already says how many samples it has;
        // its first sample's file name would mislabel it.
        datasetName: origin.job_type === 'seurat.multisample.v1' ? null : (row.original_filename || null),
        jobType: origin.job_type,
        savedVersion: saved,
        stopAfter: parameters.stopAfter || 'umap',
        resolution: Number.isFinite(parameters.clusterResolution) ? parameters.clusterResolution : null,
        cellMetadata: cellMetadataOf(row.metadata_json),
        createdAt: row.created_at,
      });
    }
    return results;
  }

  async function trialsFor(studyId) {
    const { rows } = await db.query(
      `SELECT ar.id, ar.trial_number, ar.created_at, ar.cancel_requested_at, ar.agent_principal_id, ar.delegation_id,
              ep.canonical_json, j.status AS job_status, j.result_analysis_object_id, j.completed_at,
              ao.metadata_json AS object_metadata,
              (SELECT a.metadata_json FROM job_artifacts a WHERE a.job_id = j.id AND a.artifact_type = ANY($2::text[])
                ORDER BY a.created_at, a.id LIMIT 1) AS artifact_metadata
         FROM agent_runs ar JOIN execution_plans ep ON ep.id = ar.plan_id JOIN jobs j ON j.id = ar.job_id
         LEFT JOIN analysis_objects ao ON ao.id = j.result_analysis_object_id
        WHERE ar.study_id = $1 ORDER BY ar.trial_number`,
      [studyId, RESULT_ARTIFACT_TYPES]
    );
    // The full bounded trial history: every attempted variant, not only the best.
    return rows.map((row) => {
      const plan = JSON.parse(row.canonical_json);
      const finished = row.job_status === 'completed' && !row.cancel_requested_at
        && (row.object_metadata || row.artifact_metadata);
      return {
        runId: row.id,
        trialNumber: row.trial_number,
        agentPrincipalId: row.agent_principal_id,
        delegationId: row.delegation_id,
        chosenParameters: plan.choices,
        jobStatus: row.job_status,
        cancelRequested: Boolean(row.cancel_requested_at),
        resultAnalysisObjectId: row.result_analysis_object_id,
        summary: finished ? boundedSummary(parseMetadata(row.object_metadata || row.artifact_metadata)) : null,
        createdAt: row.created_at,
        completedAt: row.completed_at,
      };
    });
  }

  async function withTrials(row) {
    const trials = await trialsFor(row.id);
    return { ...publicStudy(row, trials), selection: selectByRule(row.selection_rule_json, trials) };
  }

  async function listForHuman(actor, projectId) {
    requireHuman(actor);
    await db.requireProjectRole(actor.userId, projectId, READ_ROLES);
    const { rows } = await db.query(
      `SELECT se.*, ${RELEASE_STATE},
              (SELECT ao.metadata_json FROM agent_runs ar JOIN jobs j ON j.id = ar.job_id
                 JOIN analysis_objects ao ON ao.id = j.result_analysis_object_id
                WHERE ar.id = se.accepted_run_id) AS accepted_object_metadata
         FROM study_envelopes se ${RELEASE_JOIN}
        WHERE se.project_id = $1 ORDER BY se.created_at DESC, se.id DESC LIMIT 100`, [String(projectId)]);
    // A study's accepted result can feed a follow-on study; its columns are
    // what that study's column settings may name.
    return {
      schema: 'cairn.studies.v1',
      studies: rows.map((row) => ({
        ...publicStudy(row),
        ...(row.accepted_object_metadata ? { acceptedCellMetadata: cellMetadataOf(row.accepted_object_metadata) } : {}),
      })),
      ownResults: await ownResults(actor, projectId),
    };
  }

  async function getForHuman(actor, projectId, studyId) {
    requireHuman(actor);
    await db.requireProjectRole(actor.userId, projectId, READ_ROLES);
    if (!STUDY_ID.test(String(studyId))) throw codedError('NOT_FOUND', 'Study not found.', 404);
    const { rows } = await db.query(
      `SELECT se.*, ${RELEASE_STATE} FROM study_envelopes se ${RELEASE_JOIN} WHERE se.id = $1 AND se.project_id = $2`,
      [studyId, String(projectId)]);
    if (!rows[0]) throw codedError('NOT_FOUND', 'Study not found.', 404);
    return withTrials(rows[0]);
  }

  async function close(actor, projectId, studyId) {
    requireHuman(actor);
    if (!STUDY_ID.test(String(studyId))) throw codedError('NOT_FOUND', 'Study not found.', 404);
    return withTransaction(async (client) => {
      await db.requireProjectRole(actor.userId, projectId, WRITE_ROLES);
      const { rows } = await client.query(
        `UPDATE study_envelopes SET status = 'closed', closed_at = now(), closed_by_user_id = $3
          WHERE id = $1 AND project_id = $2 AND status = 'open' RETURNING *`,
        [studyId, String(projectId), actor.userId]
      );
      if (!rows[0]) throw codedError('NOT_FOUND', 'Open study not found.', 404);
      await recordAutomationEvent(client, {
        projectId, actor, action: 'study.closed', decision: 'allowed', targetType: 'study', targetId: studyId,
      });
      return publicStudy(rows[0]);
    });
  }

  // Agents see only open studies their sponsor created in the delegated project.
  async function listForAgent(actor) {
    const { rows } = await db.query(
      `SELECT se.*, ${RELEASE_STATE} FROM study_envelopes se ${RELEASE_JOIN}
        WHERE se.project_id = $1 AND se.created_by_user_id = $2 AND se.status = 'open'
        ORDER BY se.created_at DESC LIMIT 100`,
      [actor.delegation.projectId, actor.sponsorUserId]
    );
    return rows.map((row) => publicStudy(row));
  }

  async function getForAgent(actor, studyId) {
    if (!STUDY_ID.test(String(studyId))) throw codedError('NOT_FOUND', 'Study not found.', 404);
    const { rows } = await db.query(
      `SELECT se.*, ${RELEASE_STATE} FROM study_envelopes se ${RELEASE_JOIN}
        WHERE se.id = $1 AND se.project_id = $2 AND se.created_by_user_id = $3`,
      [studyId, actor.delegation.projectId, actor.sponsorUserId]
    );
    if (!rows[0]) throw codedError('NOT_FOUND', 'Study not found.', 404);
    const study = await withTrials(rows[0]);
    // Result summaries are disclosed only with results.read (spec 13.2).
    if (!(actor.delegation.capabilities || []).includes('results.read')) {
      study.trials = study.trials.map((t) => ({ ...t, summary: null }));
      study.selection = study.selection ? { rule: study.selection.rule } : null;
    }
    return study;
  }

  return { create, listForHuman, getForHuman, close, listForAgent, getForAgent, trialsFor };
}

module.exports = { createStudyService, publicStudy, selectByRule, checkCombinations, STUDY_ID };
