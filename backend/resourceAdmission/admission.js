'use strict';

// Plans, admission, cancellation, results, and acceptance for agent runs of
// approved workflow releases (docs/spec.md 11-13).
//
// Admission is one transaction: recheck authority, check every budget level,
// reserve, create the run receipt, and enqueue the job. A single advisory lock
// serializes agent admissions so concurrent agents cannot both take the last
// unit of any shared budget. Reservations are never refunded.

const crypto = require('crypto');
const { openDevelopment } = require('../openDevelopment');
const { chargedAgentRunCpuSql, delegationChargedCpuSql } = require('./cpuCharge');
const { WRITE_ROLES, READ_ROLES, codedError } = require('../policy/agentCapabilities');
const { recordAutomationEvent } = require('../automation/automationAudit');
const { canonicalJson, sha256, RESULT_ARTIFACT_TYPES } = require('../workflowTrust/catalog');
const { assertSupportedSeuratPipelineDataset } = require('../seuratPipeline');
const { assertSupportedSpatialSeuratDataset } = require('../spatialPipeline');
const { slurmConfig } = require('../executors/slurm');
const { boundedSummary, parseMetadata } = require('./summaries');
const { coverageFromMetadata, technicalValidation, coverageWarning } = require('./coverage');

const PLAN_TTL_SECONDS = 3600;
const MAX_OPEN_PLANS_PER_DELEGATION = 20;
const NON_TERMINAL = ['created', 'queued', 'running', 'waiting_for_user'];
const PLAN_ID = /^plan_[0-9a-f]{24}$/;
const RUN_ID = /^run_[0-9a-f]{24}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;
const DIGEST = /^[0-9a-f]{64}$/;

function envLimit(name, fallback, max) {
  const n = Number(process.env[name]);
  return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : fallback;
}

// Open development mode raises the defaults; explicit settings still win.
function installationLimits() {
  const open = openDevelopment();
  return {
    maxOutstandingRuns: envLimit('AGENT_MAX_OUTSTANDING_RUNS', open ? 10 : 4, 100),
    maxOutstandingRunsPerSponsor: envLimit('AGENT_MAX_OUTSTANDING_RUNS_PER_SPONSOR', open ? 10 : 2, 100),
  };
}

function budgetError(scope, message) {
  const error = codedError('BUDGET_EXCEEDED', message, 429);
  error.details = { budget: scope };
  return error;
}

function rejectUnknown(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw codedError('INVALID_INPUT', 'A JSON object is required.', 400);
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw codedError('UNKNOWN_FIELD', `Unknown field: ${key.slice(0, 64)}.`, 400);
  }
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function datasetForHandler(row) {
  return {
    projectId: row.project_id, fileType: row.file_type, uploadStatus: row.upload_status,
    validationStatus: row.validation_status, internalStorageKey: row.internal_storage_key,
  };
}

// Server-derived run state. Execution, technical validation, and scientific
// acceptance are separate facts (spec 12.2, 13.3).
function runState(row) {
  const cancel = Boolean(row.cancel_requested_at);
  switch (row.job_status) {
    case 'created':
    case 'queued': return cancel ? 'cancel_requested' : 'queued';
    case 'running':
    case 'waiting_for_user': return cancel ? 'cancel_requested' : 'running';
    case 'completed': {
      const late = row.delegation_revoked_at && row.completed_at
        && new Date(row.delegation_revoked_at) < new Date(row.completed_at);
      if (!(row.result_analysis_object_id || row.result_artifact_id) || cancel || late) return 'quarantined';
      return 'candidate_ready';
    }
    case 'failed': return 'failed';
    case 'canceled': return 'canceled';
    default: return 'unknown';
  }
}

const RUN_SELECT = `
  SELECT ar.*, j.status AS job_status, j.error_json AS job_error, j.result_analysis_object_id, j.started_at, j.completed_at, j.canceled_at,
         ep.canonical_json, ad.revoked_at AS delegation_revoked_at, ap.display_name AS agent_display_name,
         se.accepted_run_id, se.name AS study_name,
         (SELECT a.id FROM job_artifacts a WHERE a.job_id = j.id AND a.artifact_type = ANY('${'{'}${RESULT_ARTIFACT_TYPES.join(',')}${'}'}'::text[])
           ORDER BY a.created_at, a.id LIMIT 1) AS result_artifact_id,
         EXISTS (SELECT 1 FROM result_acceptances ra WHERE ra.run_id = ar.id) AS ever_accepted
    FROM agent_runs ar
    JOIN jobs j ON j.id = ar.job_id
    JOIN execution_plans ep ON ep.id = ar.plan_id
    JOIN agent_delegations ad ON ad.id = ar.delegation_id
    JOIN agent_principals ap ON ap.id = ar.agent_principal_id
    JOIN study_envelopes se ON se.id = ar.study_id`;

// A run that failed produced no result, so nothing could be selected from it:
// it does not use up one of the study's trials. Failed runs are still charged
// the CPU they used, and a study allows at most as many failures as trials, so
// an agent cannot retry a failing analysis without bound.
function failedRunSql(run) {
  return `EXISTS (SELECT 1 FROM jobs rj WHERE rj.id = ${run}.job_id AND rj.status = 'failed')`;
}

function forAgent(actor, run) {
  return { ...run, madeByThisDelegation: run.delegationId === actor.delegation.id };
}

function publicRun(row) {
  const plan = JSON.parse(row.canonical_json);
  const state = runState(row);
  const failureCode=parseMetadata(row.job_error).code;
  // The worker stores only vetted text: a domain message, a public-safe handler
  // explanation (for example why a method's R script stopped), or "Handler failed.".
  const storedMessage=String(parseMetadata(row.job_error).message||'').slice(0,240);
  const failureMessage=require('../jobs/jobErrors').SAFE_HANDLER_DOMAIN_MESSAGES[failureCode]
    ||(failureCode==='HANDLER_ERROR'&&storedMessage&&storedMessage!=='Handler failed.'?storedMessage:null);
  return {
    id: row.id,
    projectId: row.project_id,
    studyId: row.study_id,
    studyName: row.study_name,
    trialNumber: row.trial_number,
    agent: { principalId: row.agent_principal_id, displayName: row.agent_display_name },
    sponsorUserId: Number(row.sponsor_user_id),
    delegationId: row.delegation_id,
    planId: row.plan_id,
    planDigest: row.plan_digest,
    requestId: row.request_id,
    release: plan.release,
    executionTarget: plan.executionTarget || 'local',
    inputs: plan.inputs,
    choices: plan.choices,
    state,
    ...(state === 'failed'
      ? {
          failure: {
            code: failureMessage && failureCode !== 'HANDLER_ERROR' ? failureCode : 'ANALYSIS_FAILED',
            message: failureMessage || 'The analysis stopped with an internal error. The project owner can read its log under Runs & results.'
          }
        }
      : {}),
    jobStatus: row.job_status,
    reservation: {
      cpus: row.reserved_cpus,
      memoryMiB: row.reserved_memory_mib,
      maxWallSeconds: row.max_wall_seconds,
      cpuSeconds: Number(row.reserved_cpu_seconds)
    },
    resultAnalysisObjectId: state === 'candidate_ready' ? row.result_analysis_object_id || null : null,
    resultArtifactId: state === 'candidate_ready' ? row.result_artifact_id || null : null,
    acceptance: row.accepted_run_id === row.id ? 'accepted' : row.ever_accepted ? 'superseded' : 'none',
    cancelRequestedAt: row.cancel_requested_at,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    canceledAt: row.canceled_at
  };
}

// The run finished and its outputs were checked; whether it covered most of
// its data is reported next to that, with a warning when it did not.
function validationOf(metadata) {
  const coverage = coverageFromMetadata(metadata);
  const warning = coverageWarning(coverage);
  return {
    technicalValidation: technicalValidation(coverage),
    ...(coverage ? { coverage } : {}),
    ...(warning ? { warnings: [warning] } : {}),
  };
}

function createAdmissionService({ db, withTransaction, approvals, attestRunnerRuntime = null }) {
  async function liveDelegation(client, actor, { lock = false } = {}) {
    const { rows } = await client.query(
      `SELECT d.id FROM agent_delegations d JOIN agent_principals p ON p.id = d.agent_principal_id
        WHERE d.id = $1 AND d.revoked_at IS NULL AND d.expires_at > now() AND p.status = 'active'
        ${lock ? 'FOR UPDATE OF d' : ''}`,
      [actor.delegation.id]
    );
    if (!rows[0]) throw codedError('AGENT_CREDENTIAL_INVALID', 'The agent credential is not valid.', 401);
  }

  async function studyForAgent(client, actor, studyId, { lock = false } = {}) {
    const { rows } = await client.query(
      `SELECT * FROM study_envelopes WHERE id = $1 AND project_id = $2 AND created_by_user_id = $3 ${lock ? 'FOR UPDATE' : ''}`,
      [String(studyId), actor.delegation.projectId, actor.sponsorUserId]
    );
    if (!rows[0]) throw codedError('NOT_FOUND', 'Study not found.', 404);
    if (rows[0].status !== 'open') throw codedError('STUDY_CLOSED', 'This study is closed.', 409);
    return rows[0];
  }

  // The release a study runs now: its own, or the release its approval was
  // carried to when a server update left the method unchanged (approvals.js).
  // The plan records that release and approval.
  async function approvedRelease(client, study) {
    const releases = await approvals.ensureCatalog();
    const { rows } = await client.query(
      `SELECT wa2.id, wa2.release_id FROM workflow_approvals wa
         JOIN workflow_approvals wa2 ON wa2.project_id = wa.project_id
          AND COALESCE(wa2.origin_approval_id, wa2.id) = COALESCE(wa.origin_approval_id, wa.id)
         JOIN workflow_releases wr ON wr.id = wa2.release_id
        WHERE wa.id = $1 AND wa2.revoked_at IS NULL AND wr.status = 'current' AND wa2.release_digest = wr.digest
        ORDER BY wa2.created_at DESC LIMIT 1`,
      [study.approval_id]
    );
    const release = rows[0] && releases.find((r) => r.id === rows[0].release_id);
    if (!release) {
      throw codedError('RELEASE_NOT_APPROVED', 'The study workflow release is not currently approved.', 409);
    }
    return { ...release, approvalId: rows[0].id };
  }

  async function pinnedInput(client, study, datasetId, release, { secondary = false } = {}) {
    const input = study.inputs_json.find((entry) => entry.datasetId === datasetId);
    if (!input) throw codedError('STUDY_AMENDMENT_REQUIRED', 'That dataset is not an input of this study.', 409);
    const { rows } = await client.query('SELECT * FROM datasets WHERE id = $1 AND project_id = $2', [datasetId, study.project_id]);
    if (!rows[0] || rows[0].sha256 !== input.datasetSha256) {
      throw codedError('INPUT_CHANGED', 'The pinned input version is no longer available.', 409);
    }
    if (input.sourceRunId || input.sourceJobId) {
      const { rows: objects } = await client.query(
        'SELECT 1 FROM analysis_objects WHERE id = $1 AND project_id = $2', [input.analysisObjectId, study.project_id]);
      if (!objects[0]) throw codedError('INPUT_CHANGED', 'The pinned source result is no longer available.', 409);
    }
    if (release.jobType === 'seurat.multisample.v1') {
      // The job reads every dataset in the sample sheet: all must be unchanged,
      // and the plan's dataset must be the sheet's primary (first) sample.
      const sheet = study.protected_json.samples || [];
      if (!secondary && sheet[0]?.datasetId !== datasetId) {
        throw codedError('STUDY_AMENDMENT_REQUIRED', 'Plan multi-sample runs on the first dataset of the sample sheet.', 409);
      }
      for (const entry of study.inputs_json) {
        const { rows: pinned } = await client.query('SELECT * FROM datasets WHERE id = $1 AND project_id = $2', [
          entry.datasetId,
          study.project_id
        ]);
        if (!pinned[0] || pinned[0].sha256 !== entry.datasetSha256) {
          throw codedError('INPUT_CHANGED', 'A pinned sample is no longer available in its exact version.', 409);
        }
        try { assertSupportedSeuratPipelineDataset(datasetForHandler(pinned[0])); } catch (error) {
          throw codedError('INPUT_NOT_APPLICABLE', error.message, 409);
        }
      }
    }
    if (release.jobType === 'seurat.pipeline.v1' || release.jobType === 'spatial.seurat.v1') {
      const check = release.jobType === 'seurat.pipeline.v1' ? assertSupportedSeuratPipelineDataset : assertSupportedSpatialSeuratDataset;
      try { check(datasetForHandler(rows[0])); } catch (error) {
        throw codedError('INPUT_NOT_APPLICABLE', error.message, 409);
      }
    }
    return { input, dataset: rows[0] };
  }

  function resolveChoices(study, choices = {}, schema = {}) {
    if (!choices || typeof choices !== 'object' || Array.isArray(choices)) {
      throw codedError('INVALID_INPUT', 'choices must be an object.', 400);
    }
    const variations = study.variations_json;
    const resolved = {};
    for (const key of Object.keys(choices)) {
      if (!Object.prototype.hasOwnProperty.call(variations, key)) {
        throw codedError('STUDY_AMENDMENT_REQUIRED', `'${key.slice(0, 64)}' is not a permitted variation in this study.`, 409);
      }
    }
    for (const [key, allowed] of Object.entries(variations)) {
      const chosen = Object.prototype.hasOwnProperty.call(choices, key);
      // A gene panel the agent may choose is optional: leaving it out keeps the
      // release default (top variable genes) rather than sending '*'.
      if (!chosen && allowed.includes('*') && schema[key]?.type === 'geneList') continue;
      const value = chosen ? choices[key] : allowed[0];
      // Defense in depth: a design parameter is never varied, even if a study
      // row says otherwise. Only display gene panels accept free text.
      if (schema[key]?.role === 'design') {
        throw codedError('PROTECTED_PARAMETER', `'${key.slice(0, 64)}' is a study design choice and must be fixed.`, 409);
      }
      const freeText = allowed.includes('*') && schema[key]?.type === 'geneList';
      if (freeText) {
        try {
          require('../scientificChoices').scientificText(schema[key].type, value);
        } catch (error) {
          throw codedError('STUDY_CONSTRAINT_VIOLATION', error.message, 409);
        }
      }
      if (!freeText && !allowed.some((candidate) => sameValue(candidate, value))) {
        throw codedError('STUDY_AMENDMENT_REQUIRED', `That value of '${key}' is outside the study's permitted options.`, 409);
      }
      resolved[key] = value;
    }
    return resolved;
  }

  // The saved result a follow-on plan reads, so the plan can run on the
  // computer that holds it. Authorization happens again in the plan's
  // transaction; this only picks the computer.
  async function followOnInputObject(actor, body) {
    if (typeof body.studyId !== 'string' || typeof body.datasetId !== 'string') return null;
    const { rows } = await db.query(
      'SELECT inputs_json FROM study_envelopes WHERE id = $1 AND project_id = $2 AND created_by_user_id = $3',
      [body.studyId, actor.delegation.projectId, actor.sponsorUserId]);
    const inputs = rows[0]?.inputs_json || [];
    const input = (Array.isArray(inputs) ? inputs : []).find((entry) => entry.datasetId === body.datasetId);
    return input && (input.sourceRunId || input.sourceJobId) ? input.analysisObjectId || null : null;
  }

  // A study with one input (or a sample sheet, planned on its first sample)
  // already says which dataset to plan on, so the agent may leave it out.
  async function withDefaultDataset(actor, body) {
    if (body.datasetId !== undefined || typeof body.studyId !== 'string') return body;
    const { rows } = await db.query(
      'SELECT inputs_json, protected_json FROM study_envelopes WHERE id = $1 AND project_id = $2 AND created_by_user_id = $3',
      [body.studyId, actor.delegation.projectId, actor.sponsorUserId]);
    const inputs = Array.isArray(rows[0]?.inputs_json) ? rows[0].inputs_json : [];
    const first = rows[0]?.protected_json?.samples?.[0]?.datasetId;
    if (typeof first === 'string') return { ...body, datasetId: first };
    if (inputs.length === 1) return { ...body, datasetId: inputs[0].datasetId };
    if (inputs.length > 1) {
      throw codedError('INVALID_INPUT',
        `This study has ${inputs.length} inputs; pass datasetId (one of ${inputs.map((entry) => entry.datasetId).join(', ')}).`, 400);
    }
    return body;
  }

  // A plan that repeats the study's accepted run (same release, input and
  // choices) would only reproduce it; say so before budget is spent.
  async function acceptedTwin(client, study, spec) {
    if (!study.accepted_run_id) return {};
    const { rows } = await client.query(
      `SELECT ep.canonical_json FROM agent_runs ar JOIN execution_plans ep ON ep.id = ar.plan_id WHERE ar.id = $1`,
      [study.accepted_run_id]);
    if (!rows[0]) return {};
    let prior;
    try { prior = JSON.parse(rows[0].canonical_json); } catch { return {}; }
    // The release digest also covers server code, which changes between
    // deployments without changing the analysis; the workflow version and the
    // resolved parameters (which pin library method source) decide it.
    const same = prior.release?.key === spec.release.key && prior.release?.version === spec.release.version
      && prior.inputs?.datasetId === spec.inputs.datasetId
      && (prior.inputs?.analysisObjectId || null) === (spec.inputs.analysisObjectId || null)
      && canonicalJson(prior.parameters || {}) === canonicalJson(spec.parameters || {});
    return same ? {
      alreadyAccepted: {
        runId: study.accepted_run_id,
        note: 'This study already has an accepted run of the same workflow version, input and settings. Read it with get_run_results instead of submitting this plan.',
      },
    } : {};
  }

  async function createPlan(actor, body = {}) {
    rejectUnknown(body, ['studyId', 'datasetId', 'choices']);
    await approvals.ensureOpenApprovals?.(actor.delegation.projectId);
    body = await withDefaultDataset(actor, body);
    // Runs of a user who computes on their own computer execute there, so the
    // plan pins that computer's attested R runtime. Asked before the
    // transaction: it is a round trip to the runner.
    let attestation = null;
    if (attestRunnerRuntime) {
      try {
        attestation = await attestRunnerRuntime(actor.sponsorUserId,
          { projectId: actor.delegation.projectId, analysisObjectId: await followOnInputObject(actor, body) });
      } catch (error) {
        throw codedError(error.code || 'WORKFLOW_RUNTIME_UNAVAILABLE', error.message, error.status || 503);
      }
    }
    return withTransaction(async (client) => {
      await liveDelegation(client, actor);
      const study = await studyForAgent(client, actor, body.studyId);
      const release = await approvedRelease(client, study);
      let runnerPin = null;
      if (attestation && study.execution_target !== 'slurm') {
        try {
          runnerPin = require('../workflowTrust/manifest').runnerRuntimePin(release, attestation);
        } catch (error) {
          throw codedError(error.code, error.message, 409);
        }
      }
      if (
        !runnerPin &&
        !(study.execution_target === 'slurm'
          ? release.definition.trust.slurmRuntime
          : release.definition.trust.runtime)
      )
        throw codedError(
          'WORKFLOW_RUNTIME_REQUIRED',
          study.execution_target === 'slurm'
            ? 'The cluster has no R runtime on record for approved workflows. The administrator sets it.'
            : 'R on this server has not answered yet. Try again in a minute, or connect a computer on the Compute page.',
          409
        );
      if (typeof body.datasetId !== 'string') throw codedError('INVALID_INPUT', 'datasetId is required: use one of the study inputs listed by get_study.', 400);
      const { input } = await pinnedInput(client, study, body.datasetId, release);
      const choices = resolveChoices(study, body.choices, release.definition.parameterSchema);
      let parameters;
      try {
        parameters = release.validateParameters({ ...study.protected_json, ...choices });
      } catch (error) {
        // Individually permitted values can still violate a joint constraint.
        throw codedError('STUDY_CONSTRAINT_VIOLATION', error.message, 409);
      }
      const { rows: open } = await client.query(
        `SELECT COUNT(*)::int AS n FROM execution_plans ep
          WHERE ep.delegation_id = $1 AND ep.expires_at > now()
            AND NOT EXISTS (SELECT 1 FROM agent_runs ar WHERE ar.plan_id = ep.id)`,
        [actor.delegation.id]
      );
      if (open[0].n >= MAX_OPEN_PLANS_PER_DELEGATION) {
        throw codedError('RATE_LIMITED', 'Too many unsubmitted plans. Let some expire or submit them.', 429);
      }
      const { rows: clock } = await client.query(`SELECT now() + ($1 || ' seconds')::interval AS expires_at`, [String(PLAN_TTL_SECONDS)]);
      const expiresAt = new Date(clock[0].expires_at).toISOString();
      let sampleInputs;
      if(release.jobType==='seurat.multisample.v1') {
        if (parameters.samples[0].datasetId !== input.datasetId)
          throw codedError('INVALID_INPUT', 'Use the first registered sample as the dataset anchor.', 400);
        sampleInputs=[];
        for (const sample of parameters.samples)
          sampleInputs.push((await pinnedInput(client, study, sample.datasetId, release, { secondary: true })).input);
      }
      const spec = {
        schema: 'cairn.execution-plan.v1',
        projectId: actor.delegation.projectId,
        actor: {
          kind: 'agent',
          principalId: actor.principalId,
          sponsorUserId: actor.sponsorUserId,
          delegationId: actor.delegation.id,
          delegationVersion: actor.delegation.version,
          policySchema: actor.delegation.policy.schema
        },
        release: {
          id: release.id,
          key: release.key,
          version: release.version,
          digest: release.digest,
          jobType: release.jobType
        },
        approvalId: release.approvalId,
        study: { id: study.id },
        inputs: {
          datasetId: input.datasetId,
          datasetSha256: input.datasetSha256,
          analysisObjectId: input.analysisObjectId,
          ...(sampleInputs ? { samples: sampleInputs } : {})
        },
        choices,
        parameters,
        // Any plan that names a contrast pins its sample snapshot by digest;
        // the claim-time recheck refuses the run if the design changed.
        ...(typeof parameters.contrastId === 'string'
          ? {
              design: await require('../workflowTrust/design').pinDesign(
                client,
                actor.delegation.projectId,
                input.analysisObjectId,
                parameters.contrastId
              )
            }
          : {}),
        resources: release.definition.resources,
        executionTarget: study.execution_target || 'local',
        outputs: release.definition.outputs,
        validation: release.definition.validation,
        trust: {
          ...release.definition.trust,
          runtime: runnerPin
            ? runnerPin.runtime
            : study.execution_target === 'slurm'
              ? release.definition.trust.slurmRuntime
              : release.definition.trust.runtime,
          ...(runnerPin ? { runtimeSource: runnerPin.runtimeSource } : {})
        },
        expiresAt
      };
      const canonical = canonicalJson(spec);
      const digest = sha256(canonical);
      const id = `plan_${crypto.randomBytes(12).toString('hex')}`;
      await client.query(
        `INSERT INTO execution_plans (id, project_id, delegation_id, agent_principal_id, sponsor_user_id, study_id,
           release_id, approval_id, canonical_json, digest, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, actor.delegation.projectId, actor.delegation.id, actor.principalId, actor.sponsorUserId, study.id,
          release.id, release.approvalId, canonical, digest, expiresAt]
      );
      await recordAutomationEvent(client, {
        projectId: actor.delegation.projectId, actor, action: 'plan.created', decision: 'allowed',
        targetType: 'plan', targetId: id,
      });
      return { id, digest, plan: spec, ...(await acceptedTwin(client, study, spec)) };
    });
  }

  async function getPlan(actor, planId) {
    if (!PLAN_ID.test(String(planId))) throw codedError('NOT_FOUND', 'Plan not found.', 404);
    const { rows } = await db.query(
      `SELECT ep.*, ar.id AS run_id FROM execution_plans ep LEFT JOIN agent_runs ar ON ar.plan_id = ep.id
        WHERE ep.id = $1 AND ep.delegation_id = $2`,
      [planId, actor.delegation.id]
    );
    if (!rows[0]) throw codedError('NOT_FOUND', 'Plan not found.', 404);
    return { id: rows[0].id, digest: rows[0].digest, runId: rows[0].run_id, plan: JSON.parse(rows[0].canonical_json) };
  }

  async function runRow(runner, runId, extra = '', params = []) {
    const { rows } = await runner.query(`${RUN_SELECT} WHERE ar.id = $1 ${extra}`, [runId, ...params]);
    return rows[0] || null;
  }

  async function submitRun(actor, body = {}) {
    rejectUnknown(body, ['planId', 'planDigest', 'requestId']);
    if (!PLAN_ID.test(String(body.planId))) throw codedError('INVALID_INPUT', 'planId is required.', 400);
    if (!DIGEST.test(String(body.planDigest))) throw codedError('INVALID_INPUT', 'planDigest is required.', 400);
    if (!REQUEST_ID.test(String(body.requestId))) {
      throw codedError('INVALID_REQUEST_ID', 'requestId must be 8-80 letters, digits, "-" or "_".', 400);
    }
    return withTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('cairn-agent-admission'))");
      await liveDelegation(client, actor, { lock: true });

      const { rows: prior } = await client.query(
        'SELECT id, plan_id, plan_digest FROM agent_runs WHERE delegation_id = $1 AND request_id = $2',
        [actor.delegation.id, body.requestId]
      );
      if (prior[0]) {
        if (prior[0].plan_id !== body.planId || prior[0].plan_digest !== body.planDigest) {
          throw codedError('IDEMPOTENCY_CONFLICT', 'This requestId was already used for a different submission.', 409);
        }
        return { run: publicRun(await runRow(client, prior[0].id)), replayed: true };
      }

      const { rows: plans } = await client.query(
        `SELECT ep.*, (ep.expires_at <= now()) AS expired, ar.id AS run_id
           FROM execution_plans ep LEFT JOIN agent_runs ar ON ar.plan_id = ep.id
          WHERE ep.id = $1 AND ep.delegation_id = $2`,
        [body.planId, actor.delegation.id]
      );
      const planRow = plans[0];
      if (!planRow) throw codedError('NOT_FOUND', 'Plan not found.', 404);
      if (planRow.digest !== body.planDigest) throw codedError('PLAN_DIGEST_MISMATCH', 'The plan digest does not match.', 409);
      if (planRow.run_id) {
        const error = codedError('PLAN_ALREADY_SUBMITTED', 'This plan was already submitted under another requestId.', 409);
        error.details = { runId: planRow.run_id };
        throw error;
      }
      if (planRow.expired) throw codedError('PLAN_STALE', 'This plan has expired. Create a new plan.', 409);
      const plan = JSON.parse(planRow.canonical_json);

      // Recheck everything the plan relied on: authority can change after planning.
      const { rows: member } = await client.query(
        'SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2 FOR SHARE',
        [actor.delegation.projectId, actor.sponsorUserId]
      );
      if (!member[0] || !WRITE_ROLES.includes(member[0].role)) {
        throw codedError('SCOPE_DENIED', 'The sponsor can no longer run project workflows.', 403);
      }
      const study = await studyForAgent(client, actor, plan.study.id, { lock: true });
      const release = await approvedRelease(client, study);
      if (release.digest !== plan.release.digest || release.approvalId !== plan.approvalId) {
        throw codedError('PLAN_STALE', 'The approved release changed after planning. Create a new plan.', 409);
      }
      const { dataset } = await pinnedInput(client, study, plan.inputs.datasetId, release);
      for (const pinned of plan.inputs.samples || []) {
        const current = await pinnedInput(client, study, pinned.datasetId, release, { secondary: true });
        if (current.input.datasetSha256 !== pinned.datasetSha256)
          throw codedError('INPUT_CHANGED', 'A multi-sample input changed.', 409);
      }

      const executionTarget = plan.executionTarget || 'local';
      if (executionTarget === 'slurm' && !slurmConfig().enabled) {
        throw codedError('TARGET_UNQUALIFIED', 'The Slurm target is not available on this installation.', 409);
      }
      const cpuSeconds = plan.resources.cpus * plan.resources.maxWallSeconds;
      const limits = installationLimits();
      const policy = actor.delegation.policy;
      const outstanding = `ar.job_id IN (SELECT id FROM jobs WHERE status = ANY($2::text[]))`;
      const { rows: [counts] } = await client.query(
        `SELECT
           (SELECT COUNT(*)::int FROM agent_runs ar WHERE ${outstanding}) AS installation_outstanding,
           (SELECT COUNT(*)::int FROM agent_runs ar WHERE ar.sponsor_user_id = $3 AND ${outstanding}) AS sponsor_outstanding,
           (SELECT COUNT(*)::int FROM agent_runs ar WHERE ar.delegation_id = $1 AND ${outstanding}) AS delegation_outstanding,
           ${delegationChargedCpuSql('$1')} AS delegation_cpu,
           (SELECT COUNT(*)::int FROM agent_runs tr WHERE tr.study_id = $4 AND NOT ${failedRunSql('tr')}) AS study_trials,
           (SELECT COUNT(*)::int FROM agent_runs fr WHERE fr.study_id = $4 AND ${failedRunSql('fr')}) AS study_failures,
           (SELECT COALESCE(MAX(trial_number), 0)::int FROM agent_runs WHERE study_id = $4) AS last_trial_number,
           (SELECT COUNT(*)::int FROM agent_runs ar WHERE ar.study_id = $4 AND ${outstanding}) AS study_outstanding,
           (SELECT COALESCE(SUM(${chargedAgentRunCpuSql('sr')}), 0)::bigint FROM agent_runs sr WHERE sr.study_id = $4) AS study_cpu`,
        [actor.delegation.id, NON_TERMINAL, actor.sponsorUserId, study.id]
      );
      if (counts.installation_outstanding >= limits.maxOutstandingRuns) {
        throw budgetError('installation', 'The installation is at its limit of active agent runs.');
      }
      if (counts.sponsor_outstanding >= limits.maxOutstandingRunsPerSponsor) {
        throw budgetError('sponsor', "The sponsor's agents are at their limit of active runs.");
      }
      if (counts.delegation_outstanding >= policy.maxOutstandingRuns) {
        throw budgetError('delegation', 'This agent is at its limit of active runs.');
      }
      if (Number(counts.delegation_cpu) + cpuSeconds > policy.maxReservedCpuSeconds) {
        throw budgetError('delegation-compute', "This agent's compute budget is exhausted.");
      }
      if (counts.study_trials >= study.max_trials) {
        throw budgetError('study-trials', 'This study has used all of its trials.');
      }
      if (counts.study_failures >= study.max_trials) {
        throw budgetError('study-failures',
          openDevelopment()
            ? 'This study has had as many failed runs as it has trials. Read the failures with get_run, then set up a corrected study with create_study.'
            : 'This study has had as many failed runs as it has trials. Read the failures with get_run, then ask your sponsor to adjust the study.');
      }
      if (counts.study_outstanding >= study.max_outstanding_runs) {
        throw budgetError('study-outstanding', 'This study is at its limit of active runs.');
      }
      if (Number(counts.study_cpu) + cpuSeconds > Number(study.max_cpu_seconds)) {
        throw budgetError('study-compute', "This study's compute budget is exhausted.");
      }

      // Enqueue exactly the planned job. Owner is the sponsor (workspace owner);
      // the agent run record names the actual actor and delegation.
      const jobId = db.genId('job');
      const maxAttempts = db.RETRYABLE_DURABLE_JOB_TYPES.has(plan.release.jobType) ? 2 : 1;
      // Follow-on releases consume the accepted object. Preserve the dataset
      // in the plan for provenance, but omit it from the object-only R receipt.
      // That holds whether the source is an accepted study result or the
      // sponsor's own saved pipeline result (sourceJobId, no source study).
      const followOn = study.source_study_id || (study.inputs_json || []).some((entry) => entry.sourceJobId || entry.sourceRunId);
      const jobDatasetId = followOn ? null : dataset.id;
      // A plan that pinned a computer's runtime runs on that computer, even if
      // the sponsor has since chosen another one as their default.
      const pinnedRunnerId = plan.trust?.runtimeSource?.kind === 'runner' ? plan.trust.runtimeSource.runnerId : null;
      if (pinnedRunnerId) {
        const { rows: live } = await client.query(
          'SELECT 1 FROM compute_runners WHERE id = $1 AND owner_user_id = $2 AND revoked_at IS NULL',
          [pinnedRunnerId, actor.sponsorUserId]
        );
        if (!live[0]) throw codedError('PLAN_STALE', 'The computer this plan was made for is no longer connected. Make a new plan.', 409);
      }
      await client.query(
        `INSERT INTO jobs (id, owner_user_id, project_id, analysis_object_id, dataset_id, job_type, status,
           parameters_json, max_attempts, execution_target${pinnedRunnerId ? ', runner_id' : ''})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10${pinnedRunnerId ? ', $11' : ''})`,
        [jobId, actor.sponsorUserId, actor.delegation.projectId, plan.inputs.analysisObjectId, jobDatasetId,
          plan.release.jobType, db.INITIAL_JOB_STATUS, JSON.stringify(plan.parameters), maxAttempts, executionTarget,
          ...(pinnedRunnerId ? [pinnedRunnerId] : [])]
      );
      const runId = `run_${crypto.randomBytes(12).toString('hex')}`;
      await client.query(
        `INSERT INTO agent_runs (id, project_id, delegation_id, agent_principal_id, sponsor_user_id, credential_id,
           study_id, plan_id, plan_digest, request_id, job_id, trial_number, reserved_cpus, reserved_memory_mib,
           max_wall_seconds, reserved_cpu_seconds)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [runId, actor.delegation.projectId, actor.delegation.id, actor.principalId, actor.sponsorUserId, actor.credentialId,
          study.id, planRow.id, planRow.digest, body.requestId, jobId, counts.last_trial_number + 1, plan.resources.cpus,
          plan.resources.memoryMiB, plan.resources.maxWallSeconds, cpuSeconds]
      );
      await recordAutomationEvent(client, {
        projectId: actor.delegation.projectId, actor, action: 'run.admitted', decision: 'allowed',
        targetType: 'run', targetId: runId, requestId: body.requestId,
      });
      return { run: publicRun(await runRow(client, runId)), replayed: false };
    });
  }

  async function getRunForAgent(actor, runId) {
    if (!RUN_ID.test(String(runId))) throw codedError('NOT_FOUND', 'Run not found.', 404);
    // Readable: any run the same sponsor's agents made in this project, so an
    // agent delegated again (a new identity) still sees the work it builds on.
    // Changing a run (cancel) stays limited to the delegation that made it.
    const row = await runRow(db, runId, 'AND ar.project_id = $2 AND ar.sponsor_user_id = $3',
      [actor.delegation.projectId, actor.sponsorUserId]);
    if (!row) throw codedError('NOT_FOUND', 'Run not found.', 404);
    return forAgent(actor, publicRun(row));
  }

  async function listRunsForAgent(actor, { limit } = {}) {
    const bounded = Math.min(100, Math.max(1, Number(limit) || 50));
    const { rows } = await db.query(
      `${RUN_SELECT} WHERE ar.project_id = $1 AND ar.sponsor_user_id = $2 ORDER BY ar.created_at DESC, ar.id DESC LIMIT $3`,
      [actor.delegation.projectId, actor.sponsorUserId, bounded]
    );
    return rows.map((row) => forAgent(actor, publicRun(row)));
  }

  async function resultsForAgent(actor, runId) {
    const run = await getRunForAgent(actor, runId);
    if (run.state !== 'candidate_ready') {
      return { run, result: null, reason: `Results are not available while the run is ${run.state}.` };
    }
    if (run.resultArtifactId) {
      const { rows } = await db.query(
        'SELECT id, artifact_type, created_at, metadata_json FROM job_artifacts WHERE id = $1 AND project_id = $2',
        [run.resultArtifactId, actor.delegation.projectId]
      );
      if (!rows[0]) return { run, result: null, reason: 'The result artifact is unavailable.' };
      const metadata = parseMetadata(rows[0].metadata_json);
      return {
        run,
        result: {
          artifactId: rows[0].id,
          artifactType: rows[0].artifact_type,
          createdAt: rows[0].created_at,
          summary: boundedSummary(metadata),
          ...validationOf(metadata),
          scientificAcceptance: run.acceptance,
        },
      };
    }
    const { rows } = await db.query(
      'SELECT id, object_type, created_at, metadata_json FROM analysis_objects WHERE id = $1 AND project_id = $2',
      [run.resultAnalysisObjectId, actor.delegation.projectId]
    );
    if (!rows[0]) return { run, result: null, reason: 'The result object is unavailable.' };
    const metadata = parseMetadata(rows[0].metadata_json);
    return {
      run,
      result: {
        analysisObjectId: rows[0].id,
        objectType: rows[0].object_type,
        createdAt: rows[0].created_at,
        summary: boundedSummary(metadata),
        ...validationOf(metadata),
        scientificAcceptance: run.acceptance,
      },
    };
  }

  async function cancelForAgent(actor, runId) {
    if (!RUN_ID.test(String(runId))) throw codedError('NOT_FOUND', 'Run not found.', 404);
    return withTransaction(async (client) => {
      const { rows } = await client.query(
        'SELECT * FROM agent_runs WHERE id = $1 AND delegation_id = $2 FOR UPDATE', [runId, actor.delegation.id]);
      const run = rows[0];
      if (!run) throw codedError('NOT_FOUND', 'Run not found.', 404);
      const { rows: jobs } = await client.query('SELECT status FROM jobs WHERE id = $1 FOR UPDATE', [run.job_id]);
      const status = jobs[0]?.status;
      if (NON_TERMINAL.includes(status)) {
        if (!run.cancel_requested_at) {
          await client.query('UPDATE agent_runs SET cancel_requested_at = now() WHERE id = $1', [runId]);
          await recordAutomationEvent(client, {
            projectId: actor.delegation.projectId, actor, action: 'run.cancel-requested', decision: 'allowed',
            targetType: 'run', targetId: runId,
          });
        }
        // A queued job has not started: cancel it now. A running job is stopped
        // at its next claim boundary and any late output is quarantined; the
        // reservation is retained either way.
        await client.query(
          `UPDATE jobs SET status = 'canceled', canceled_at = now(), updated_at = now(), claim_token = NULL,
             lease_expires_at = NULL,
             logs_json = (logs_json::jsonb || '[{"level":"info","message":"Canceled by the delegated agent."}]'::jsonb)::text
           WHERE id = $1 AND status IN ('created', 'queued') AND result_analysis_object_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM job_artifacts a WHERE a.job_id = $1)`,
          [run.job_id]
        );
      }
      return publicRun(await runRow(client, runId));
    });
  }

  async function listRunsForHuman(actor, projectId, { studyId } = {}) {
    await db.requireProjectRole(actor.userId, projectId, READ_ROLES);
    const params = [String(projectId)];
    let filter = '';
    if (studyId !== undefined) { params.push(String(studyId)); filter = ' AND ar.study_id = $2'; }
    const { rows } = await db.query(
      `${RUN_SELECT} WHERE ar.project_id = $1${filter} ORDER BY ar.created_at DESC, ar.id DESC LIMIT 200`, params);
    const runs = rows.map(publicRun);
    const objectIds = runs.map((r) => r.resultAnalysisObjectId).filter(Boolean);
    const artifactIds = runs.map((r) => r.resultArtifactId).filter(Boolean);
    const summaries = new Map();
    if (objectIds.length) {
      const { rows: objects } = await db.query(
        'SELECT id, metadata_json FROM analysis_objects WHERE project_id = $1 AND id = ANY($2::text[])',
        [String(projectId), objectIds]);
      for (const o of objects) summaries.set(o.id, parseMetadata(o.metadata_json));
    }
    if (artifactIds.length) {
      const { rows: artifacts } = await db.query(
        'SELECT id, metadata_json FROM job_artifacts WHERE project_id = $1 AND id = ANY($2::text[])',
        [String(projectId), artifactIds]);
      for (const a of artifacts) summaries.set(a.id, parseMetadata(a.metadata_json));
    }
    for (const r of runs) {
      const metadata = summaries.get(r.resultAnalysisObjectId || r.resultArtifactId);
      r.summary = metadata ? boundedSummary(metadata) : null;
      if (metadata) Object.assign(r, validationOf(metadata));
    }
    return { schema: 'cairn.agent-runs.v1', runs };
  }

  // Human acceptance: compare-and-swap on the study's accepted-result pointer,
  // so an old decision cannot overwrite a newer one.
  async function acceptByHuman(actor, projectId, runId, body = {}) {
    if (actor?.kind !== 'human') throw codedError('HUMAN_ACTOR_REQUIRED', 'This operation requires a signed-in person.', 403);
    rejectUnknown(body, ['expectedAcceptedRunId', 'note', 'acknowledgeCoverage']);
    if (!Object.prototype.hasOwnProperty.call(body, 'expectedAcceptedRunId')
        || (body.expectedAcceptedRunId !== null && !RUN_ID.test(String(body.expectedAcceptedRunId)))) {
      throw codedError('INVALID_INPUT', 'expectedAcceptedRunId is required (a run id or null).', 400);
    }
    if (!RUN_ID.test(String(runId))) throw codedError('NOT_FOUND', 'Run not found.', 404);
    let note = body.note === undefined || body.note === null ? null : String(body.note).trim().slice(0, 1900) || null;
    return withTransaction(async (client) => {
      await db.requireProjectRole(actor.userId, projectId, WRITE_ROLES);
      const { rows: base } = await client.query(
        'SELECT study_id FROM agent_runs WHERE id = $1 AND project_id = $2', [runId, String(projectId)]);
      if (!base[0]) throw codedError('NOT_FOUND', 'Run not found.', 404);
      const { rows: studies } = await client.query('SELECT * FROM study_envelopes WHERE id = $1 FOR UPDATE', [base[0].study_id]);
      const study = studies[0];
      const row = await runRow(client, runId);
      const run = publicRun(row);
      if (run.state !== 'candidate_ready') {
        throw codedError('RESULT_NOT_ACCEPTABLE', `A ${run.state} run cannot be accepted.`, 409);
      }
      if ((study.accepted_run_id || null) !== body.expectedAcceptedRunId) {
        const error = codedError('BASELINE_CHANGED', 'The accepted result changed since you reviewed it.', 409);
        error.details = { acceptedRunId: study.accepted_run_id || null };
        throw error;
      }
      if (study.accepted_run_id === runId) return run;
      // A result that tested only a minority of its groups can be accepted,
      // but only on purpose and with a reason, which is kept with the decision.
      const resultMetadata = await resultMetadataOf(client, run);
      const coverage = coverageFromMetadata(resultMetadata);
      if (coverage && coverage.low) {
        if (body.acknowledgeCoverage !== true || !note) {
          const error = codedError('COVERAGE_ACKNOWLEDGEMENT_REQUIRED',
            `${coverageWarning(coverage)} To accept it anyway, confirm and give a reason.`, 409);
          error.details = { coverage };
          throw error;
        }
        note = `Accepted with low coverage (${coverage.text}): ${note}`;
      }
      const version = study.accepted_version + 1;
      await client.query(
        'UPDATE study_envelopes SET accepted_run_id = $2, accepted_version = $3 WHERE id = $1',
        [study.id, runId, version]
      );
      await client.query(
        `INSERT INTO result_acceptances (id, project_id, study_id, run_id, result_analysis_object_id, result_artifact_id,
           accepted_by_user_id, previous_run_id, accepted_version, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [`acc_${crypto.randomBytes(12).toString('hex')}`, String(projectId), study.id, runId,
          run.resultAnalysisObjectId, run.resultAnalysisObjectId ? null : run.resultArtifactId,
          actor.userId, study.accepted_run_id, version, note]
      );
      await recordAutomationEvent(client, {
        projectId, actor, action: 'result.accepted', decision: 'allowed', targetType: 'run', targetId: runId,
      });
      return publicRun(await runRow(client, runId));
    });
  }

  async function resultMetadataOf(client, run) {
    if (run.resultArtifactId && !run.resultAnalysisObjectId) {
      const { rows } = await client.query('SELECT metadata_json FROM job_artifacts WHERE id = $1 AND project_id = $2',
        [run.resultArtifactId, run.projectId]);
      return rows[0] ? parseMetadata(rows[0].metadata_json) : null;
    }
    if (!run.resultAnalysisObjectId) return null;
    const { rows } = await client.query('SELECT metadata_json FROM analysis_objects WHERE id = $1 AND project_id = $2',
      [run.resultAnalysisObjectId, run.projectId]);
    return rows[0] ? parseMetadata(rows[0].metadata_json) : null;
  }

  return {
    createPlan, getPlan, submitRun, getRunForAgent, listRunsForAgent, resultsForAgent, cancelForAgent,
    listRunsForHuman, acceptByHuman,
  };
}

module.exports = { createAdmissionService, runState, installationLimits };
