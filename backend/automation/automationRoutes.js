'use strict';

// Agent-facing automation API: /api/automation/v1 (docs/spec.md section 15).
// Authenticated only by an agent bearer credential. Every handler checks the
// effective authority (sponsor's current role ∩ delegation ∩ project) through
// authorizeAgentOperation before reading or writing anything.

const express = require('express');
const { openDevelopment } = require('../openDevelopment');
const { delegationChargedCpuSql } = require('../resourceAdmission/cpuCharge');
const { readAgentCredential } = require('../actors/agentCredentials');
const { authorizeAgentOperation } = require('../actors/delegations');
const { publicCatalog, codedError } = require('../policy/agentCapabilities');
const { recordAutomationEvent } = require('./automationAudit');

const API_VERSION = 'cairn.automation.v1';
const MAX_RATE_LIMIT_KEYS = 10000;
// Matches the audit table's reason_code constraint.
const AUDIT_REASON = /^[A-Z][A-Z_]{2,63}$/;
// Audit actions are lowercase (workflow.executeApproved -> workflow.execute-approved);
// a camelCase action would fail the table's constraint and go unrecorded.
const auditAction = (prefix, capability) => `${prefix}.${capability.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

const RETRY = Object.freeze({
  AGENT_CREDENTIAL_REQUIRED: 'never',
  AGENT_CREDENTIAL_INVALID: 'never',
  SCOPE_DENIED: 'never',
  CAPABILITY_UNAVAILABLE: 'never',
  RATE_LIMITED: 'after-delay',
  RESULT_FILE_UNAVAILABLE: 'after-delay',
  WORKFLOW_SOURCE_CHANGED: 'after-operator-restart',
  PROPOSAL_LIMIT: 'after-review',
  BUDGET_EXCEEDED: 'after-review',
  STUDY_AMENDMENT_REQUIRED: 'never',
  RELEASE_NOT_APPROVED: 'never',
  PLAN_STALE: 'new-plan',
  IDEMPOTENCY_CONFLICT: 'never',
  SERVICE_UNAVAILABLE: 'same-request-id',
  SANDBOX_CLOSED: 'never',
  INVALID_SCRIPT: 'fix_input',
});

function sendError(res, status, code, message, actor, details) {
  res.status(status).json({
    error: message,
    code,
    ...(details ? { details } : {}),
    // A 400 means the request itself was wrong: fixing it and retrying works.
    retry: RETRY[code] || (status >= 500 ? 'same-request-id' : status === 400 ? 'fix_input' : 'never'),
    correlationId: actor?.correlationId || null,
  });
}

function createRateLimiter() {
  const windows = new Map();
  return function allow(key, maxPerMinute, now = Date.now()) {
    let entry = windows.get(key);
    if (!entry || now >= entry.resetAt) {
      if (!entry && windows.size >= MAX_RATE_LIMIT_KEYS) {
        for (const [k, v] of windows) if (now >= v.resetAt) windows.delete(k);
        if (windows.size >= MAX_RATE_LIMIT_KEYS) return { allowed: false, retryAfter: 60 };
      }
      entry = { count: 0, resetAt: now + 60000 };
      windows.set(key, entry);
    }
    entry.count += 1;
    const resetIn = Math.ceil((entry.resetAt - now) / 1000);
    if (entry.count > maxPerMinute) return { allowed: false, retryAfter: resetIn, remaining: 0, resetIn };
    return { allowed: true, remaining: maxPerMinute - entry.count, resetIn };
  };
}

// What can be run next on this result: approved follow-on releases (marker
// genes, standard figures) and the sponsor's open studies of them. Figures
// and marker tables come from those runs, so an agent learns how to see
// more than summary numbers. Nothing here grants anything.
async function followOnsForRun({ approvals, studies }, actor, run) {
  const key = run?.release?.key;
  if (!key) return [];
  const releases = (await approvals.listApprovedForProject(actor.delegation.projectId))
    .filter((r) => (r.inputs || []).some((input) => input.kind === 'analysis_object' && (input.fromReleases || []).includes(key)));
  if (!releases.length) return [];
  const canPlan = (actor.delegation.capabilities || []).includes('workflow.plan');
  const open = canPlan ? await studies.listForAgent(actor) : [];
  const accepted = run.acceptance === 'accepted';
  return releases.map((r) => {
    const recipes = r.parameterSchema?.recipe?.values;
    const studiesOfRelease = open.filter((study) => (study.currentReleaseId || study.releaseId) === r.id)
      .map((study) => ({ studyId: study.id, name: study.name, variations: study.variations }));
    return {
      releaseId: r.id, key: r.key, title: r.title,
      ...(Array.isArray(recipes) ? { figureRecipes: recipes } : {}),
      openStudies: studiesOfRelease,
      next: studiesOfRelease.length
        ? 'Plan a run in one of openStudies, then read it with inspect_run and preview_artifact.'
        : openDevelopment()
          ? 'Set up a study with create_study (datasetIds for raw files, or sourceAnalysisObjectId for a saved result).'
          : accepted
            ? 'Ask your sponsor to open a study of this release on the accepted result.'
            : 'Follow-on steps run on a clustering a person accepted. Recommend a trial, then ask your sponsor to accept it and open a study of this release.',
    };
  });
}

async function budgetFor(db, actor) {
  const max = Number(actor.delegation.policy?.maxReservedCpuSeconds) || 0;
  const { rows } = await db.query(
    `SELECT ${delegationChargedCpuSql('$1')} AS used`, [actor.delegation.id]);
  const used = Number(rows[0]?.used) || 0;
  return { reservedCpuSeconds: used, maxReservedCpuSeconds: max, remainingCpuSeconds: Math.max(0, max - used),
    note: 'A queued or running run holds its worst-case CPU time (CPUs x maximum wall time); when it ends, only the CPU time it used is charged.' };
}

function automationRoutes({
  db, delegations, proposals, readModels, studies, admission, approvals, targets, sandboxes, reports, notebook, ledger
}) {
  const inspection = require('./inspection').createRunInspection({ db, admission });
  const analysisQuery = require('./analysisQuery').createAnalysisQuery({ db });
  const router = express.Router();
  const rateLimit = createRateLimiter();

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Cairn-Automation-Version', API_VERSION);
    next();
  });

  router.use(async (req, res, next) => {
    const credential = readAgentCredential(req);
    if (!credential.present) {
      return sendError(res, 401, 'AGENT_CREDENTIAL_REQUIRED', 'An agent credential is required for this API.');
    }
    if (!credential.token) return sendError(res, 401, 'AGENT_CREDENTIAL_INVALID', 'The agent credential is not valid.');
    let resolved;
    try {
      resolved = await delegations.resolveAgentCredential(credential.token);
    } catch {
      return sendError(res, 503, 'SERVICE_UNAVAILABLE', 'Agent authorization is temporarily unavailable.');
    }
    if (!resolved.actor) return sendError(res, 401, resolved.failure, 'The agent credential is not valid.');
    const perMinute = resolved.actor.delegation.policy.maxRequestsPerMinute || 60;
    const limit = rateLimit(resolved.actor.credentialId, perMinute);
    // Advertise the budget on every response so a client can pace itself.
    res.setHeader('RateLimit-Limit', String(perMinute));
    if (limit.remaining !== undefined) res.setHeader('RateLimit-Remaining', String(limit.remaining));
    if (limit.resetIn !== undefined) res.setHeader('RateLimit-Reset', String(limit.resetIn));
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter));
      return sendError(res, 429, 'RATE_LIMITED', 'Too many requests for this agent credential.', resolved.actor);
    }
    req.actor = resolved.actor;
    return next();
  });

  // Body parsing happens only after authentication so unauthenticated callers
  // cannot make the server buffer large bodies.
  router.use(express.json({ limit: '1mb', strict: true }));

  const route = (capability, handler) => async (req, res) => {
    const actor = req.actor;
    const projectId = req.params.projectId;
    if (capability) {
      const denial = authorizeAgentOperation(actor, capability, projectId);
      if (denial) {
        try {
          await recordAutomationEvent(db, {
            projectId: actor.delegation.projectId, actor, action: auditAction('denied', capability), decision: 'denied',
            reasonCode: denial, targetType: 'project', targetId: projectId,
          });
        } catch {
          // A denial that cannot be recorded is still a denial.
        }
        // Say which rule applied; all three facts are already in `context`.
        const reason = projectId !== actor.delegation?.projectId ? 'other-project'
          : !actor.delegation?.capabilities?.includes(capability) ? 'missing-capability' : 'sponsor-role';
        const message = {
          'other-project': 'This agent works only in its own project; use the project id from `context`.',
          'missing-capability': `This agent was not delegated the ${capability} capability.`,
          'sponsor-role': "The sponsor's project role does not allow this operation.",
        }[reason];
        return sendError(res, 403, denial, message, actor, { reason });
      }
    }
    try {
      const result = await handler(req, actor);
      if (result === null || result === undefined) return sendError(res, 404, 'NOT_FOUND', 'Not found.', actor);
      return res.status(result.__status || 200).json(result.__status ? result.body : result);
    } catch (error) {
      // The server's code changed after it started (an update in progress):
      // nothing can be trusted until an operator restarts it. Say so, rather
      // than leaving the agent to retry an internal error.
      if (error.code === 'WORKFLOW_SOURCE_CHANGED') {
        console.error(`[automation] ${req.method} refused: server code changed since startup; restart required (${actor?.correlationId || '-'}).`);
        return sendError(res, 503, 'WORKFLOW_SOURCE_CHANGED',
          'The server was updated while running. Ask the operator to restart it, then repeat this request.', actor);
      }
      // A result file of a run on a compute runner that has not reached the
      // server yet (the runner is offline or the copy is still in progress).
      if (['STORAGE_OBJECT_MISSING', 'STORAGE_UNAVAILABLE', 'RUNNER_OFFLINE'].includes(error.code)) {
        return sendError(res, 503, 'RESULT_FILE_UNAVAILABLE',
          'This result file is still on the computer that ran the analysis. It is copied here while that computer is online; try again in a minute.',
          actor);
      }
      const status = Number(error.status) || (error.code === 'NOT_FOUND' ? 404 : 500);
      if (status >= 500) {
        console.error(`[automation] ${req.method} request failed (${error.code || 'INTERNAL'}) (${actor?.correlationId || '-'}).`);
        return sendError(res, 500, 'INTERNAL', 'The request could not be completed.', actor);
      }
      // A refused attempt to change something (no pinned runtime, budget spent,
      // superseded release, ...) belongs in the audit beside capability
      // denials, so the sponsor sees what the agent tried, not only what worked.
      if (capability && req.method !== 'GET' && status !== 404 && AUDIT_REASON.test(String(error.code || ''))) {
        try {
          await recordAutomationEvent(db, {
            projectId: actor.delegation.projectId, actor, action: auditAction('refused', capability), decision: 'denied',
            reasonCode: error.code, targetType: 'project', targetId: projectId,
          });
        } catch {
          // The refusal stands even if it cannot be recorded.
        }
      }
      return sendError(res, status, error.code || 'INVALID_REQUEST', error.message, actor, error.details);
    }
  };

  // Earlier agents the same sponsor delegated in this project (for example
  // before a revoke and re-delegation), so a new agent knows there is work to
  // read: their runs (runs list --mine) and notes (notebook show).
  async function earlierAgentsFor(database, actor) {
    const { rows } = await database.query(
      `SELECT d.id, p.display_name, d.created_at, d.revoked_at, d.expires_at,
              (SELECT COUNT(*)::int FROM agent_runs ar WHERE ar.delegation_id = d.id) AS runs,
              (SELECT COUNT(*)::int FROM agent_notebook_notes n WHERE n.delegation_id = d.id) AS notes
         FROM agent_delegations d JOIN agent_principals p ON p.id = d.agent_principal_id
        WHERE d.project_id = $1 AND d.sponsor_user_id = $2 AND d.id <> $3
        ORDER BY d.created_at DESC LIMIT 20`,
      [actor.delegation.projectId, actor.sponsorUserId, actor.delegation.id]);
    return rows.filter((row) => row.runs > 0 || row.notes > 0).map((row) => ({
      displayName: row.display_name,
      delegatedAt: row.created_at,
      endedAt: row.revoked_at || (new Date(row.expires_at) < new Date() ? row.expires_at : null),
      runs: row.runs,
      notes: row.notes,
    }));
  }

  router.get('/context', route(null, async (req, actor) => ({
    schema: 'cairn.automation.context.v1',
    apiVersion: API_VERSION,
    actor: { kind: 'agent', principalId: actor.principalId, displayName: actor.agentDisplayName },
    sponsor: { userId: actor.sponsorUserId, currentProjectRole: actor.sponsorRole },
    delegation: {
      id: actor.delegation.id,
      version: actor.delegation.version,
      projectId: actor.delegation.projectId,
      capabilities: actor.delegation.capabilities,
      effectiveCapabilities: actor.delegation.capabilities
        .filter((name) => !authorizeAgentOperation(actor, name, actor.delegation.projectId)),
      disclosureProfile: actor.delegation.disclosureProfile,
      policy: actor.delegation.policy,
      policyNote: 'allowArbitraryCode and allowCandidateCodeExecution are fixed off: no route runs agent code outside a sandbox. Your own R runs in sandboxes when the delegation has development.executeCandidate (see effectiveCapabilities).',
      expiresAt: actor.delegation.expiresAt,
    },
    credential: { id: actor.credentialId, expiresAt: actor.credentialExpiresAt },
    // Open development installations: every method is approved and the agent
    // sets up its own studies and sandboxes.
    openDevelopment: openDevelopment(),
    // How much of the compute budget is left, so an agent can plan within it
    // instead of finding out at submission.
    budget: await budgetFor(db, actor),
    earlierAgents: await earlierAgentsFor(db, actor),
    rateLimit: { requestsPerMinute: actor.delegation.policy.maxRequestsPerMinute || 60, headers: ['RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After'] },
    catalog: publicCatalog(),
    correlationId: actor.correlationId,
  })));

  router.get('/projects/:projectId', route('metadata.read', (req, actor) => readModels.projectSummary(actor)));
  router.get('/projects/:projectId/datasets', route('metadata.read',
    (req, actor) => readModels.listDatasets(actor, { limit: req.query.limit })));
  // ?scope=mine lists runs by this sponsor's agents (each marked madeByThisDelegation);
  // otherwise bounded project history.
  router.get('/projects/:projectId/runs', route('results.read', async (req, actor) => (req.query.scope === 'mine'
    ? { schema: 'cairn.automation.agent-runs.v1', runs: await admission.listRunsForAgent(actor, { limit: req.query.limit }) }
    : readModels.listRuns(actor, { limit: req.query.limit, analysisObjectId: analysisObjectFilter(req.query.analysisObjectId) }))));

  router.post('/projects/:projectId/proposals', route('proposal.create', async (req, actor) => {
    const { proposal, replayed } = await proposals.createForAgent(actor, req.body);
    return { __status: replayed ? 200 : 201, body: { schema: 'cairn.automation.proposal.v1', replayed, proposal } };
  }));
  router.get('/projects/:projectId/proposals', route('proposal.create', async (req, actor) => ({
    schema: 'cairn.automation.proposals.v1',
    proposals: await proposals.listForAgent(actor, { limit: req.query.limit }),
  })));
  router.get('/projects/:projectId/proposals/:proposalId', route('proposal.create', async (req, actor) => ({
    schema: 'cairn.automation.proposal.v1',
    proposal: await proposals.getForAgent(actor, req.params.proposalId),
  })));

  // Approved workflow execution (docs/spec.md phase 2).
  router.get('/projects/:projectId/workflows', route('workflow.plan', async (req, actor) => {
    const releases = await approvals.listApprovedForProject(actor.delegation.projectId);
    return {
      schema: 'cairn.automation.workflows.v1',
      releases,
      ...(releases.length ? {} : {
        note: 'No workflow release is approved in this project right now. Approvals lapse when the workflow code or runtime changes; ask your sponsor to approve the current releases.',
      }),
    };
  }));
  // Verified code first: every reviewed workflow and library method, approved
  // here or not, so an agent checks it before writing its own R.
  // ?key=<entry key> returns that entry in full; ?detail=brief lists every
  // entry without parameter schemas, deviations and upstream notes.
  router.get('/projects/:projectId/verified-code', route('metadata.read', async (req, actor) => {
    const listed = await require('./verifiedCode').listVerifiedCode(approvals, actor.delegation.projectId);
    const key = typeof req.query.key === 'string' ? req.query.key : undefined;
    if (key !== undefined) {
      const entry = (listed.entries || []).find((item) => item.key === key);
      if (!entry) {
        throw codedError('NOT_FOUND', `No verified entry ${key}. Keys: ${(listed.entries || []).map((item) => item.key).join(', ')}.`, 404);
      }
      return { schema: 'cairn.automation.verified-code.v1', entries: [entry] };
    }
    if (req.query.detail === 'brief') {
      return {
        schema: 'cairn.automation.verified-code.v1',
        guidance: listed.guidance,
        entries: (listed.entries || []).map((full) => {
          const { parameters, outputs, methodOutputs } = full;
          const entry = { ...full };
          for (const key of ['parameters', 'deviations', 'upstream', 'inputs', 'outputs', 'methodOutputs', 'modalities']) delete entry[key];
          return {
          ...entry,
          parameterKeys: Array.isArray(parameters) ? parameters.map((p) => p.key || p.name).filter(Boolean) : undefined,
          outputs: Array.isArray(methodOutputs) ? methodOutputs.map((o) => o.name)
            : Array.isArray(outputs) ? outputs.map((o) => o?.name).filter(Boolean) : undefined,
          };
        }),
        workflows: (listed.workflows || []).map(({ steps, ...workflow }) => ({
          ...workflow, steps: Array.isArray(steps) ? steps.length : undefined,
        })),
        next: 'Pass key for one entry in full (parameters, outputs, deviations).',
      };
    }
    return { schema: 'cairn.automation.verified-code.v1', ...listed };
  }));
  router.get('/projects/:projectId/targets', route('metadata.read', (req, actor) => targets.list(actor.sponsorUserId)));
  router.get('/projects/:projectId/studies', route('workflow.plan', async (req, actor) => ({
    schema: 'cairn.automation.studies.v1',
    studies: await studies.listForAgent(actor),
  })));
  // Open development mode only: the agent sets up its own study (refused
  // otherwise with HUMAN_ACTOR_REQUIRED).
  router.post('/projects/:projectId/studies', route('workflow.plan', async (req, actor) => ({
    __status: 201,
    body: { schema: 'cairn.automation.study.v1', study: await studies.create(actor, req.params.projectId, req.body || {}) },
  })));
  router.get('/projects/:projectId/studies/:studyId', route('workflow.plan', async (req, actor) => ({
    schema: 'cairn.automation.study.v1',
    study: await studies.getForAgent(actor, req.params.studyId),
  })));
  // The plan's trust section pins every R package and source file; the digest
  // covers them, so by default the response names how many instead of
  // listing hundreds of entries. ?detail=full returns the whole plan.
  const planView = (result, req) => {
    if (req.query?.detail === 'full' || !result?.plan?.trust) return result;
    const { trust } = result.plan;
    const runtime = trust.runtime && typeof trust.runtime === 'object'
      ? { rVersion: trust.runtime.rVersion, imageDigest: trust.runtime.imageDigest,
        packageCount: Array.isArray(trust.runtime.packages) ? trust.runtime.packages.length : undefined }
      : trust.runtime;
    return {
      ...result,
      plan: { ...result.plan, trust: { ...trust, runtime,
        ...(Array.isArray(trust.source) ? { source: undefined, sourceFileCount: trust.source.length } : {}) } },
      detail: 'Package and source lists are summarized; the digest covers them. Add ?detail=full for every entry.',
    };
  };
  router.post('/projects/:projectId/plans', route('workflow.plan', async (req, actor) => ({
    __status: 201, body: { schema: 'cairn.automation.plan.v1', ...planView(await admission.createPlan(actor, req.body), req) },
  })));
  router.get('/projects/:projectId/plans/:planId', route('workflow.plan', async (req, actor) => ({
    schema: 'cairn.automation.plan.v1', ...planView(await admission.getPlan(actor, req.params.planId), req),
  })));
  router.post('/projects/:projectId/runs', route('workflow.executeApproved', async (req, actor) => {
    const { run, replayed } = await admission.submitRun(actor, req.body);
    return { __status: replayed ? 200 : 201, body: { schema: 'cairn.automation.run.v1', replayed, run } };
  }));
  router.get('/projects/:projectId/runs/:runId', route('results.read', async (req, actor) => {
    const run = await admission.getRunForAgent(actor, req.params.runId);
    // The state and any failure first, so a caller does not dig through the record.
    return {
      schema: 'cairn.automation.run.v1', state: run.state, ...(run.failure ? { failure: run.failure } : {}),
      next: RUN_NEXT_STEP[run.state] || null, run,
    };
  }));
  router.get('/projects/:projectId/runs/:runId/results', route('results.read', async (req, actor) => ({
    schema: 'cairn.automation.run-results.v1', ...(await admission.resultsForAgent(actor, req.params.runId)),
  })));
  router.post('/projects/:projectId/runs/:runId/cancel', route('run.cancelOwn', async (req, actor) => ({
    schema: 'cairn.automation.run.v1', run: await admission.cancelForAgent(actor, req.params.runId),
  })));
  router.get(
    '/projects/:projectId/runs/:runId/inspection',
    route('results.inspect', async (req, actor) => {
      if (String(req.params.runId).startsWith('job_')) {
        return { schema: 'cairn.automation.inspection.v1', ...(await inspection.inspectHistory(actor, req.params.runId)) };
      }
      const result = await inspection.inspect(actor, req.params.runId);
      return { schema: 'cairn.automation.inspection.v1', ...result, followOns: await followOnsForRun({ approvals, studies }, actor, result.run) };
    })
  );
  // Read-only aggregate questions about a saved analysis (backend/automation/analysisQuery.js).
  router.post('/projects/:projectId/analysis-objects/:objectId/query', route('results.inspect', async (req, actor) => ({
    schema: 'cairn.automation.analysis-query.v1', ...(await analysisQuery.ask(actor, req.params.objectId, req.body)),
  })));
  router.get('/projects/:projectId/queries/:queryId', route('results.inspect', async (req, actor) => ({
    schema: 'cairn.automation.analysis-query.v1',
    ...(await analysisQuery.get(actor, req.params.queryId,
      { waitSeconds: req.query.waitSeconds === undefined ? 0 : Number(req.query.waitSeconds) })),
  })));
  router.get(
    '/projects/:projectId/runs/:runId/artifacts/:artifactId',
    route('results.inspect', async (req, actor) => ({
      schema: 'cairn.automation.artifact-preview.v1',
      ...(await inspection.artifact(actor, req.params.runId, req.params.artifactId, {
        offset: req.query.offset === undefined ? 0 : Number(req.query.offset),
        limit: req.query.limit === undefined ? 50 : Number(req.query.limit),
        format: req.query.format || 'png',
        table: req.query.table,
        group: req.query.group,
        sort: req.query.sort,
        where: req.query.where
      }))
    }))
  );

  // Project figures: what people saved, viewable by the agent, and the
  // dependency-ordered history behind any selection of them. Read as the
  // sponsor, so the sponsor's current project role bounds what is visible.
  const STATUS_BY_CODE = {
    FIGURE_NOT_FOUND: 404, ANALYSIS_OBJECT_NOT_FOUND: 404, NOT_FOUND: 404, FORBIDDEN: 403,
    EMPTY_SELECTION: 400, SELECTION_TOO_LARGE: 400, SELECTION_CYCLE: 400, INVALID_FIGURE_ID: 400,
    INVALID_ANALYSIS_OBJECT_ID: 400,
  };
  const withStatus = async (work) => {
    try { return await work(); } catch (error) {
      if (!error.status && STATUS_BY_CODE[error.code]) error.status = STATUS_BY_CODE[error.code];
      throw error;
    }
  };
  const figureView = (actor, figure, { image = false } = {}) => {
    const labels = actor.delegation.disclosureProfile === 'labels';
    const match = image && typeof figure.thumbnailB64 === 'string'
      ? /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(figure.thumbnailB64) : null;
    return {
      id: figure.id, plotType: figure.plotType, analysisObjectId: figure.analysisObjectId,
      createdByUserId: figure.createdByUserId, createdAt: figure.createdAt, updatedAt: figure.updatedAt,
      hasPreview: Boolean(figure.thumbnailB64),
      revisionOf: figure.params?.revision_of || null,
      ...(labels ? {
        title: figure.title, collection: figure.collection, tags: figure.tags, notes: figure.notes, params: figure.params
      } : {}),
      ...(match ? { image: { mimeType: match[1], base64: match[2] } } : {}),
    };
  };
  router.get('/projects/:projectId/figures', route('results.read', async (req, actor) => withStatus(async () => ({
    schema: 'cairn.automation.figures.v1',
    figures: (await db.listProjectFigures(actor.sponsorUserId, actor.delegation.projectId)).slice(0, 500)
      .map((figure) => figureView(actor, figure)),
  }))));
  router.get('/projects/:projectId/figures/:figureId', route('results.read', async (req, actor) => withStatus(async () => {
    if (!/^fig_[0-9a-f]+$/.test(req.params.figureId)) throw Object.assign(new Error('Malformed figure ID.'), { code: 'INVALID_FIGURE_ID', status: 400 });
    const figure = await db.getProjectFigure(actor.sponsorUserId, actor.delegation.projectId, req.params.figureId);
    if (!figure) return null;
    return { schema: 'cairn.automation.figure.v1', figure: figureView(actor, figure, { image: true }) };
  })));
  router.post('/projects/:projectId/figures/bundles', route('results.read', async (req, actor) => withStatus(async () => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const bundle = await require('../figureBundles').buildFigureBundle(actor.sponsorUserId, actor.delegation.projectId, {
      figureIds: body.figureIds, analysisObjectIds: body.analysisObjectIds,
    });
    await recordAutomationEvent(db, {
      projectId: actor.delegation.projectId, actor, action: 'figure.bundle-read', decision: 'allowed',
      targetType: 'project', targetId: actor.delegation.projectId,
    });
    return { schema: 'cairn.automation.figure-bundle.v1', bundle };
  })));

  // Isolated development (docs/spec.md phase 4): the agent's own R scripts.
  if (sandboxes) {
    // Remote folders a person pinned to the sandbox, on the cluster. The
    // server resolves every path; the agent never gets a shell or a key.
    router.get('/projects/:projectId/sandboxes/:sandboxId/remote/:root', route('development.executeCandidate', async (req, actor) => ({
      schema: 'cairn.automation.remote-listing.v1',
      ...(await sandboxes.listRemoteForAgent(actor, req.params.sandboxId, req.params.root,
        typeof req.query.path === 'string' ? req.query.path : '')),
    })));
    router.get('/projects/:projectId/sandboxes/:sandboxId/remote/:root/file', route('development.executeCandidate', async (req, actor) => ({
      schema: 'cairn.automation.remote-file.v1',
      ...(await sandboxes.readRemoteForAgent(actor, req.params.sandboxId, req.params.root,
        typeof req.query.path === 'string' ? req.query.path : '',
        { offset: req.query.offset === undefined ? 0 : Number(req.query.offset) })),
    })));
    router.post('/projects/:projectId/sandboxes', route('development.executeCandidate', async (req, actor) => ({
      __status: 201,
      body: { schema: 'cairn.automation.sandbox.v1', sandbox: await sandboxes.create(actor, req.params.projectId, req.body || {}) },
    })));
    router.get('/projects/:projectId/sandboxes', route('development.executeCandidate', async (req, actor) => ({
      schema: 'cairn.automation.sandboxes.v1', sandboxes: await sandboxes.listForAgent(actor),
    })));
    router.get('/projects/:projectId/sandboxes/:sandboxId', route('development.executeCandidate', async (req, actor) => ({
      schema: 'cairn.automation.sandbox.v1', sandbox: await sandboxes.getForAgent(actor, req.params.sandboxId),
    })));
    router.post('/projects/:projectId/sandboxes/:sandboxId/runs', route('development.executeCandidate', async (req, actor) => {
      const { run, replayed, warnings } = await sandboxes.submitRun(actor, req.params.sandboxId, req.body);
      return { __status: replayed ? 200 : 201,
        body: { schema: 'cairn.automation.sandbox-run.v1', replayed, run, ...(warnings ? { warnings } : {}) } };
    }));
    router.get('/projects/:projectId/sandbox-runs/:runId', route('development.executeCandidate', async (req, actor) => ({
      schema: 'cairn.automation.sandbox-run.v1', run: await sandboxes.getRunForAgent(actor, req.params.runId),
    })));
    router.post('/projects/:projectId/sandbox-runs/:runId/cancel', route('development.executeCandidate', async (req, actor) => ({
      schema: 'cairn.automation.sandbox-run.v1', run: await sandboxes.cancelForAgent(actor, req.params.runId),
    })));
    router.get('/projects/:projectId/sandbox-runs/:runId/files/*name', route('results.read', async (req, actor) => {
      const name = Array.isArray(req.params.name) ? req.params.name.join('/') : String(req.params.name);
      const file = await sandboxes.fileForAgent(actor, req.params.runId, name,
        { offset: req.query.offset === undefined ? 0 : Number(req.query.offset) });
      return {
        schema: 'cairn.automation.sandbox-file.v1', name: file.name, kind: file.kind, mimeType: file.mimeType,
        sizeBytes: file.totalBytes ?? file.content.length,
        ...(file.totalBytes !== undefined ? { offset: file.offset, nextOffset: file.nextOffset } : {}),
        ...(file.kind === 'text' ? { text: file.content.toString('utf8') } : { base64: file.content.toString('base64') }),
      };
    }));
  }

  // Reports drafted by the agent for people to review (docs/spec.md phase 5).
  if (reports) {
    router.get('/projects/:projectId/reports', route('report.write', async (req, actor) => ({
      schema: 'cairn.automation.reports.v1', reports: await reports.listForAgent(actor),
    })));
    router.post('/projects/:projectId/reports', route('report.write', async (req, actor) => {
      const { report, replayed } = await reports.createForAgent(actor, req.body);
      return { __status: replayed ? 200 : 201, body: { schema: 'cairn.automation.report.v1', replayed, report } };
    }));
    router.get('/projects/:projectId/reports/:reportId', route('report.write', async (req, actor) => ({
      schema: 'cairn.automation.report.v1', report: await reports.getForAgent(actor, req.params.reportId),
    })));
    router.post('/projects/:projectId/reports/:reportId/sections', route('report.write', async (req, actor) => {
      const { section, replayed } = await reports.writeSectionForAgent(actor, req.params.reportId, req.body);
      return { __status: replayed ? 200 : 201, body: { schema: 'cairn.automation.report-section.v1', replayed, section } };
    }));
  }

  // The agent notebook: this agent's cells by analysis tab, and Markdown notes
  // it places between them.
  if (notebook) {
    router.get('/projects/:projectId/notebook', route('metadata.read', async (req, actor) => {
      let limit;
      if (req.query.limit !== undefined) {
        limit = Number(req.query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw codedError('INVALID_INPUT', 'limit must be 1-5000.', 400);
      }
      return notebook.readForAgent(actor, {
        tab: typeof req.query.tab === 'string' ? req.query.tab : undefined,
        detail: req.query.detail === 'brief' ? 'brief' : 'full',
        limit,
      });
    }));
    router.post('/projects/:projectId/notebook/notes', route('report.write', async (req, actor) => {
      const { note, replayed } = await notebook.addNoteForAgent(actor, req.body);
      return { __status: replayed ? 200 : 201, body: { schema: 'cairn.automation.notebook-note.v1', replayed, note } };
    }));
  }

  // The analysis ledger: structured decisions, labels, findings, issues and
  // checklist answers citing run outputs, and the audit computed from them.
  if (ledger) {
    router.get('/projects/:projectId/ledger', route('metadata.read', async (req, actor) =>
      ledger.readForAgent(actor, {
        kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
        since: typeof req.query.since === 'string' ? req.query.since : undefined,
      })));
    router.post('/projects/:projectId/ledger', route('report.write', async (req, actor) => {
      const { entry, replayed } = await ledger.recordForAgent(actor, req.body);
      return { __status: replayed ? 200 : 201, body: { schema: 'cairn.automation.ledger-entry.v1', replayed, entry } };
    }));
    router.get('/projects/:projectId/ledger/audit', route('metadata.read', async (req, actor) => {
      let reportText;
      let reportCreatedAt;
      if (typeof req.query.reportId === 'string') {
        if (!reports) throw codedError('NOT_FOUND', 'Report not found.', 404);
        const report = await reports.getForAgent(actor, req.query.reportId);
        reportText = report.sections.map((section) => section.body).join('\n\n');
        reportCreatedAt = report.createdAt;
      }
      const detail = req.query.detail === 'full' ? 'full' : 'summary';
      let since;
      if (typeof req.query.since === 'string') {
        if (!/^\d{4}-\d{2}-\d{2}(T[0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(req.query.since) || Number.isNaN(Date.parse(req.query.since))) {
          throw codedError('INVALID_INPUT', 'since must be an ISO date and time.', 400);
        }
        since = req.query.since;
      }
      return { ...(await ledger.auditForAgent(actor, { reportText, reportCreatedAt, since, detail })), schema: 'cairn.automation.ledger-audit.v1' };
    }));
  }

  router.use((req, res) => sendError(res, 404, 'NOT_FOUND', 'Unknown automation operation.', req.actor));
  // Malformed JSON and other body errors.
  router.use((error, req, res, _next) => {
    const tooLarge = error && error.type === 'entity.too.large';
    sendError(res, tooLarge ? 413 : 400, tooLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON',
      tooLarge ? 'The request body is too large.' : 'The request body is not valid JSON.', req.actor);
  });
  return router;
}

// Mounted ahead of every route. Agent credentials are honored only by the
// automation API; every other route refuses them explicitly (docs/spec.md
// 16.3), and a request that mixes a human session with an agent credential is
// rejected rather than resolved in favor of either.
function agentCredentialGuard({ hasSessionCookie }) {
  return (req, res, next) => {
    // Applies to every path: Express routing is case-insensitive, so a prefix
    // check on "/api/" alone could be bypassed with "/API/...".
    const credential = readAgentCredential(req);
    if (!credential.present) return next();
    const lowerPath = req.path.toLowerCase();
    const automation = lowerPath === '/api/automation/v1' || lowerPath.startsWith('/api/automation/v1/');
    if (credential.present && hasSessionCookie(req)) {
      res.setHeader('Cache-Control', 'no-store');
      return sendError(res, 400, 'AMBIGUOUS_CREDENTIALS',
        'Send either a signed-in session or an agent credential, not both.');
    }
    if (credential.present && !automation) {
      res.setHeader('Cache-Control', 'no-store');
      return sendError(res, 403, 'AGENT_ROUTE_NOT_ADAPTED',
        'Agent credentials can only be used with the automation API.');
    }
    return next();
  };
}

function analysisObjectFilter(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^ao_[0-9a-f]{24}$/.test(value)) {
    throw codedError('INVALID_INPUT', 'analysisObjectId must be an ao_ id.', 400);
  }
  return value;
}

const RUN_NEXT_STEP = Object.freeze({
  queued: 'Check get_run again in 15-30 seconds; small runs often finish within a minute.',
  running: 'Check get_run again in 15-30 seconds; small runs often finish within a minute.',
  candidate_ready: 'Read the result with inspect_run.',
  failed: 'Read `failure`. A failed run does not use up a trial; change the plan and submit again.',
  canceled: 'The run was canceled and has no result.',
  quarantined: 'The run finished without a usable result.',
});

module.exports = { automationRoutes, agentCredentialGuard, followOnsForRun, API_VERSION };
