/**
 * Approved workflow execution by delegated agents (docs/spec.md phase 2).
 *
 * Real Express + PostgreSQL. No R is contacted: tests observe admission,
 * the queued job, the worker's claim-time recheck, and simulate completion
 * by writing the job's terminal state the way a worker would.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

const config = require('./config');
const db = require('./pgDatabase');
const storage = require('./storage');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');
const { currentReleases, buildRelease } = require('./workflowTrust/catalog');
const { useWorkflowRuntimeProfile, runtimeAttestation } = require('./_workflowRuntimeFixture');

const CONFIGURED = config.hasPostgresConnection();
const ALL_CAPS = ['metadata.read', 'results.read', 'workflow.plan', 'workflow.executeApproved', 'run.cancelOwn'];

let server;
let restoreRuntime;
const savedEnv = {};

beforeAll(async () => {
  if (!CONFIGURED) return;
  for (const key of ['DISABLE_RATE_LIMIT', 'AGENT_MAX_OUTSTANDING_RUNS', 'AGENT_MAX_OUTSTANDING_RUNS_PER_SPONSOR']) savedEnv[key] = process.env[key];
  process.env.DISABLE_RATE_LIMIT = 'true';
  restoreRuntime = useWorkflowRuntimeProfile();
  server = await startServer();
});

afterAll(async () => {
  if (!CONFIGURED) return;
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.close();
  if (restoreRuntime) restoreRuntime();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

beforeEach(async () => {
  if (!CONFIGURED) return;
  delete process.env.AGENT_MAX_OUTSTANDING_RUNS;
  delete process.env.AGENT_MAX_OUTSTANDING_RUNS_PER_SPONSOR;
  await db.resetSchemaForTests();
});

const release = () => currentReleases()[0];

async function setup({ limits = { maxOutstandingRuns: 2 }, study = {} } = {}) {
  const sponsor = await createUserWithToken({ email: 'sponsor@example.com', displayName: 'Sponsor' });
  const org = await db.createOrganization('Lab', sponsor.user.id);
  const project = await db.createProject(org.id, 'PBMC', sponsor.user.id);
  const datasetId = 'ds_0123456789abcdef';
  await db.query(
    `INSERT INTO datasets (id, project_id, owner_user_id, created_by_user_id, original_filename, internal_storage_key,
       file_type, file_size_bytes, sha256, upload_status, validation_status)
     VALUES ($1, $2, $3, $3, 'pbmc.h5', $4, 'tenx_h5', 100, $5, 'uploaded', 'valid')`,
    [datasetId, project.id, sponsor.user.id, storage.projectStorageFileKey(project.id, 'datasets', datasetId, 'pbmc.h5'), 'b'.repeat(64)]
  );
  const base = `/api/projects/${project.id}`;
  const rel = release();
  const approved = await api(server, `${base}/workflow-releases/${rel.id}/approve`, {
    method: 'POST', token: sponsor.token, body: { digest: rel.digest, note: 'Reviewed QC pipeline.' },
  });
  expect(approved.status).toBe(201);
  const created = await api(server, `${base}/studies`, {
    method: 'POST', token: sponsor.token,
    body: {
      name: 'Resolution sweep', releaseId: rel.id, datasetIds: [datasetId],
      fixedParameters: { minCells: 3, normalizationMethod: 'LogNormalize' },
      variations: { clusterResolution: [0.5, 0.8, 1.2] },
      maxTrials: 3, maxOutstandingRuns: 2, ...study,
    },
  });
  expect(created.status, JSON.stringify(created.data)).toBe(201);
  const delegation = await api(server, `${base}/agent-delegations`, {
    method: 'POST', token: sponsor.token, body: { agentName: 'Runner', capabilities: ALL_CAPS, limits },
  });
  expect(delegation.status).toBe(201);
  return {
    sponsor, project, base, datasetId, rel, study: created.data, approval: approved.data.approval,
    delegation: delegation.data.delegation, token: delegation.data.credential.token,
  };
}

function agent(ctx, path, options = {}, token = ctx.token) {
  return api(server, `/api/automation/v1/projects/${ctx.project.id}${path}`, {
    ...options, headers: { Authorization: `Bearer ${token}` },
  });
}

// Answers only the claim-time runtime attestation; no analysis reaches R.
async function attestingCallR(request) {
  if (request.path === '/runtime/workflow-trust') return { status: 200, body: runtimeAttestation() };
  throw new Error(`Unexpected R call: ${request.path}`);
}

async function plan(ctx, choices = { clusterResolution: 0.5 }, token) {
  return agent(ctx, '/plans', { method: 'POST', body: { studyId: ctx.study.id, datasetId: ctx.datasetId, choices } }, token);
}

async function submit(ctx, planned, requestId, token) {
  return agent(ctx, '/runs', { method: 'POST', body: { planId: planned.id, planDigest: planned.digest, requestId } }, token);
}

async function completeJob(jobId, projectId, ownerId) {
  const resultId = `ao_${'c'.repeat(24)}`;
  await db.query(
    `INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type, metadata_json)
     VALUES ($1, $2, $3, 'seurat', $4)`,
    [resultId, ownerId, projectId, JSON.stringify({ summary: { cells: 2638, clusters: 9, note: 'x'.repeat(200) }, secretPath: '/vault/x' })]
  );
  await db.query(`UPDATE jobs SET status = 'completed', completed_at = now(), result_analysis_object_id = $2 WHERE id = $1`, [jobId, resultId]);
  return resultId;
}

describe.skipIf(!CONFIGURED)('approved workflow journey', () => {
  it('plans, admits once, recovers a lost reply, and accepts the exact candidate', async () => {
    const ctx = await setup();
    const workflows = await agent(ctx, '/workflows');
    expect(workflows.data.releases.map((r) => r.id)).toEqual([ctx.rel.id]);
    const studies = await agent(ctx, '/studies');
    expect(studies.data.studies[0].variations).toEqual({ clusterResolution: [0.5, 0.8, 1.2] });

    const planned = await plan(ctx, { clusterResolution: 0.8 });
    expect(planned.status, JSON.stringify(planned.data)).toBe(201);
    expect(planned.data.plan.parameters).toMatchObject({ clusterResolution: 0.8, minCells: 3, normalizationMethod: 'LogNormalize' });
    expect(planned.data.plan.actor).toMatchObject({ kind: 'agent', delegationId: ctx.delegation.id });
    expect(planned.data.digest).toMatch(/^[0-9a-f]{64}$/);

    const first = await submit(ctx, planned.data, 'run-req-0001');
    expect(first.status, JSON.stringify(first.data)).toBe(201);
    expect(first.data.run).toMatchObject({ state: 'queued', trialNumber: 1, acceptance: 'none' });
    // A lost reply is recovered with the same requestId: no second admission.
    const replay = await submit(ctx, planned.data, 'run-req-0001');
    expect(replay.status).toBe(200);
    expect(replay.data).toMatchObject({ replayed: true, run: { id: first.data.run.id } });
    // A new requestId cannot reuse the plan to get a second run.
    const again = await submit(ctx, planned.data, 'run-req-0002');
    expect(again.data.code).toBe('PLAN_ALREADY_SUBMITTED');

    const { rows: jobs } = await db.query('SELECT * FROM jobs');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ job_type: 'seurat.pipeline.v1', status: 'queued', owner_user_id: String(ctx.sponsor.user.id) });
    expect(JSON.parse(jobs[0].parameters_json)).toEqual(planned.data.plan.parameters);
    expect(jobs[0].analysis_object_id).toBe(ctx.study.inputs[0].analysisObjectId);

    expect((await agent(ctx, `/runs/${first.data.run.id}/results`)).data.result).toBeNull();
    const resultId = await completeJob(jobs[0].id, ctx.project.id, ctx.sponsor.user.id);
    const results = await agent(ctx, `/runs/${first.data.run.id}/results`);
    expect(results.data.run.state).toBe('candidate_ready');
    expect(results.data.result).toMatchObject({ analysisObjectId: resultId, summary: { cells: 2638, clusters: 9 } });
    expect(JSON.stringify(results.data)).not.toContain('/vault/x');
    expect(results.data.result.summary.note).toBeUndefined();
    const humanRuns = await api(server, `${ctx.base}/agent-runs`, { token: ctx.sponsor.token });
    expect(humanRuns.data.runs[0].summary).toEqual({ cells: 2638, clusters: 9 });

    const accept = (body) => api(server, `${ctx.base}/agent-runs/${first.data.run.id}/accept`, { method: 'POST', token: ctx.sponsor.token, body });
    const accepted = await accept({ expectedAcceptedRunId: null, note: 'Looks right.' });
    expect(accepted.status, JSON.stringify(accepted.data)).toBe(200);
    expect(accepted.data.acceptance).toBe('accepted');
    const stale = await accept({ expectedAcceptedRunId: null });
    expect(stale.status).toBe(409);
    expect(stale.data.code).toBe('BASELINE_CHANGED');

    // Planning the accepted choices again says the result already exists;
    // the study's single input is the default dataset, and the plan's
    // package and source lists are summarized unless asked for.
    const twin = await agent(ctx, '/plans', { method: 'POST', body: { studyId: ctx.study.id, choices: { clusterResolution: 0.8 } } });
    expect(twin.status, JSON.stringify(twin.data)).toBe(201);
    expect(twin.data.alreadyAccepted).toMatchObject({ runId: first.data.run.id });
    expect(twin.data.plan.inputs.datasetId).toBe(ctx.datasetId);
    expect(twin.data.plan.trust.source).toBeUndefined();
    const full = await agent(ctx, `/plans/${twin.data.id}?detail=full`);
    expect(full.data.digest).toBe(twin.data.digest);
    expect(full.data.detail).toBeUndefined();
    const other = await agent(ctx, '/plans', { method: 'POST', body: { studyId: ctx.study.id, choices: { clusterResolution: 1.2 } } });
    expect(other.data.alreadyAccepted).toBeUndefined();

    const audit = await api(server, `${ctx.base}/automation-audit`, { token: ctx.sponsor.token });
    const kinds = Object.fromEntries(audit.data.events.map((e) => [e.action, e.actor.kind]));
    expect(kinds).toMatchObject({ 'workflow.approved': 'human', 'plan.created': 'agent', 'run.admitted': 'agent', 'result.accepted': 'human' });
  });

  it('flags a result that tested only a few of its groups and accepts it only with a reason', async () => {
    const ctx = await setup();
    const planned = await plan(ctx);
    const submitted = await submit(ctx, planned.data, 'run-req-cov1');
    const { rows: jobs } = await db.query('SELECT id FROM jobs');
    const resultId = await completeJob(jobs[0].id, ctx.project.id, ctx.sponsor.user.id);
    await db.query('UPDATE analysis_objects SET metadata_json = $2 WHERE id = $1', [resultId, JSON.stringify({
      summary: { cell_types_tested: 1, total_significant: 73 }, coverage: { tested: 1, skipped: 15, unit: 'cell types' },
    })]);
    const runId = submitted.data.run.id;
    const results = await agent(ctx, `/runs/${runId}/results`);
    expect(results.data.result).toMatchObject({
      technicalValidation: 'passed_with_warnings',
      coverage: { tested: 1, total: 16, low: true, text: '1 of 16 cell types tested' },
    });
    expect(results.data.result.warnings[0]).toMatch(/^Only 1 of 16 cell types were tested; 15 were skipped/);
    const listed = (await api(server, `${ctx.base}/agent-runs`, { token: ctx.sponsor.token })).data.runs[0];
    expect(listed).toMatchObject({ technicalValidation: 'passed_with_warnings', coverage: { text: '1 of 16 cell types tested' } });

    const accept = (body) => api(server, `${ctx.base}/agent-runs/${runId}/accept`, { method: 'POST', token: ctx.sponsor.token, body });
    const blocked = await accept({ expectedAcceptedRunId: null });
    expect(blocked.status).toBe(409);
    expect(blocked.data).toMatchObject({ code: 'COVERAGE_ACKNOWLEDGEMENT_REQUIRED', details: { coverage: { tested: 1, total: 16 } } });
    expect((await accept({ expectedAcceptedRunId: null, acknowledgeCoverage: true })).data.code).toBe('COVERAGE_ACKNOWLEDGEMENT_REQUIRED');
    const accepted = await accept({ expectedAcceptedRunId: null, acknowledgeCoverage: true, note: 'Only the shared cluster can be compared.' });
    expect(accepted.status, JSON.stringify(accepted.data)).toBe(200);
    const { rows: decisions } = await db.query('SELECT note FROM result_acceptances WHERE run_id = $1', [runId]);
    expect(decisions[0].note).toBe('Accepted with low coverage (1 of 16 cell types tested): Only the shared cluster can be compared.');

    // A result that covered its groups is unremarkable.
    await db.query('UPDATE analysis_objects SET metadata_json = $2 WHERE id = $1', [resultId, JSON.stringify({
      summary: { cell_types_tested: 14 }, coverage: { tested: 14, skipped: 2, unit: 'cell types' },
    })]);
    const full = await agent(ctx, `/runs/${runId}/results`);
    expect(full.data.result).toMatchObject({ technicalValidation: 'passed', coverage: { low: false } });
    expect(full.data.result.warnings).toBeUndefined();
  });

  it('keeps study, plan, and run records immutable', async () => {
    const ctx = await setup();
    const planned = await plan(ctx);
    await submit(ctx, planned.data, 'run-req-0001');
    await expect(db.query(`UPDATE study_envelopes SET max_trials = 99`)).rejects.toThrow(/immutable/);
    await expect(db.query(`UPDATE execution_plans SET digest = $1`, ['0'.repeat(64)])).rejects.toThrow(/immutable/);
    await expect(db.query(`UPDATE agent_runs SET trial_number = 9`)).rejects.toThrow(/immutable/);
    await expect(db.query('DELETE FROM agent_runs')).rejects.toThrow(/retained/);
  });
});

describe.skipIf(!CONFIGURED)('scientific scope', () => {
  it('refuses variations outside the study and arbitrary parameters', async () => {
    const ctx = await setup();
    expect((await plan(ctx, { clusterResolution: 2 })).data.code).toBe('STUDY_AMENDMENT_REQUIRED');
    expect((await plan(ctx, { minCells: 10 })).data.code).toBe('STUDY_AMENDMENT_REQUIRED');
    expect((await plan(ctx, { script: 'system("id")' })).data.code).toBe('STUDY_AMENDMENT_REQUIRED');
    const extra = await agent(ctx, '/plans', { method: 'POST', body: { studyId: ctx.study.id, datasetId: ctx.datasetId, jobType: 'expert.r.v1' } });
    expect(extra.data.code).toBe('UNKNOWN_FIELD');
    const otherDataset = await agent(ctx, '/plans', { method: 'POST', body: { studyId: ctx.study.id, datasetId: 'ds_other' } });
    expect(otherDataset.data.code).toBe('STUDY_AMENDMENT_REQUIRED');
    expect((await db.query('SELECT COUNT(*)::int AS n FROM execution_plans')).rows[0].n).toBe(0);
  });

  it('rejects individually valid values that violate a joint constraint', async () => {
    // Every value runs in some combination, so the study is accepted; the
    // one pairing that breaks the joint rule is refused when planned.
    const ctx = await setup({ study: { variations: { minFeaturesFilter: [200, 3000], maxFeaturesFilter: [2500, 5000] } } });
    expect((await plan(ctx, { minFeaturesFilter: 200, maxFeaturesFilter: 2500 })).status).toBe(201);
    const bad = await plan(ctx, { minFeaturesFilter: 3000, maxFeaturesFilter: 2500 });
    expect(bad.status).toBe(409);
    expect(bad.data.code).toBe('STUDY_CONSTRAINT_VIOLATION');
  });

  it('refuses a study in which an allowed value can never run with the fixed settings', async () => {
    const ctx = await setup();
    const refused = await api(server, `${ctx.base}/studies`, {
      method: 'POST', token: ctx.sponsor.token,
      body: { name: 'Impossible', releaseId: ctx.rel.id, datasetIds: [ctx.datasetId],
        fixedParameters: { maxFeaturesFilter: 2500 }, variations: { minFeaturesFilter: [200, 3000] }, maxTrials: 2 },
    });
    expect(refused.status).toBe(400);
    expect(refused.data.error).toMatch(/minFeaturesFilter '3000' can never run with the fixed settings/);
  });

  it('refuses inputs whose pinned version changed', async () => {
    const ctx = await setup();
    const planned = await plan(ctx);
    await db.query('UPDATE datasets SET sha256 = $1', ['d'.repeat(64)]);
    expect((await submit(ctx, planned.data, 'run-req-0001')).data.code).toBe('INPUT_CHANGED');
    expect((await plan(ctx)).data.code).toBe('INPUT_CHANGED');
  });

  it('only lets owners/admins approve releases, and only people', async () => {
    const ctx = await setup();
    const analyst = await createUserWithToken({ email: 'analyst@example.com' });
    await db.addProjectMember(ctx.project.id, analyst.user.id, 'analyst');
    await api(server, `${ctx.base}/workflow-approvals/${ctx.approval.id}/revoke`, { method: 'POST', token: ctx.sponsor.token, body: {} });
    const denied = await api(server, `${ctx.base}/workflow-releases/${ctx.rel.id}/approve`, { method: 'POST', token: analyst.token, body: {} });
    expect(denied.status).toBe(403);
    const byAgent = await api(server, `${ctx.base}/workflow-releases/${ctx.rel.id}/approve`, {
      method: 'POST', headers: { Authorization: `Bearer ${ctx.token}` }, body: {},
    });
    expect(byAgent.data.code).toBe('AGENT_ROUTE_NOT_ADAPTED');
    const acceptByAgent = await api(server, `${ctx.base}/agent-runs/run_${'0'.repeat(24)}/accept`, {
      method: 'POST', headers: { Authorization: `Bearer ${ctx.token}` }, body: {},
    });
    expect(acceptByAgent.data.code).toBe('AGENT_ROUTE_NOT_ADAPTED');
  });

  it('shows the reviewed R of library methods, including superseded releases whose bytes still match', async () => {
    const ctx = await setup();
    const releases = (await api(server, `${ctx.base}/workflow-releases`, { token: ctx.sponsor.token })).data.releases;
    const method = releases.find((r) => r.key === 'pseudobulk-de');
    expect(method.readableSource).toBe('trusted-methods/methods/pseudobulk-de.R');
    const steps = await api(server, `${ctx.base}/workflow-releases/${method.id}/steps`, { token: ctx.sponsor.token });
    expect(steps.status, JSON.stringify(steps.data)).toBe(200);
    expect(steps.data.steps.length).toBeGreaterThan(0);

    // An older run's release was superseded by a later code change elsewhere.
    const row = (await db.query('SELECT * FROM workflow_releases WHERE id = $1', [method.id])).rows[0];
    const oldId = `rel_${'a'.repeat(24)}`;
    await db.query(`INSERT INTO workflow_releases (id, release_key, version, job_type, digest, definition_json, status, superseded_at)
      VALUES ($1, $2, $3, $4, $5, $6, 'superseded', now())`,
    [oldId, row.release_key, row.version, row.job_type, 'a'.repeat(64), JSON.stringify(row.definition_json)]);
    const old = await api(server, `${ctx.base}/workflow-releases/${oldId}/steps`, { token: ctx.sponsor.token });
    expect(old.status, JSON.stringify(old.data)).toBe(200);
    expect(old.data.steps).toEqual(steps.data.steps);

    // ...but not once the R it pinned has changed.
    const changedId = `rel_${'b'.repeat(24)}`;
    const definition = { ...row.definition_json, handler: row.definition_json.handler.map((h) => (
      h.path === method.readableSource ? { ...h, sha256: 'c'.repeat(64) } : h)) };
    await db.query(`INSERT INTO workflow_releases (id, release_key, version, job_type, digest, definition_json, status, superseded_at)
      VALUES ($1, $2, $3, $4, $5, $6, 'superseded', now())`,
    [changedId, row.release_key, row.version, row.job_type, 'b'.repeat(64), JSON.stringify(definition)]);
    const changed = await api(server, `${ctx.base}/workflow-releases/${changedId}/steps`, { token: ctx.sponsor.token });
    expect(changed.status).toBe(409);
    expect((await api(server, `${ctx.base}/workflow-releases/rel_${'d'.repeat(24)}/steps`, { token: ctx.sponsor.token })).status).toBe(404);
  });

  it('says which unapproved releases replaced one the project had approved', async () => {
    const ctx = await setup();
    const row = (await db.query('SELECT * FROM workflow_releases WHERE id = $1', [ctx.rel.id])).rows[0];
    const oldId = `rel_${'e'.repeat(24)}`;
    await db.query(`INSERT INTO workflow_releases (id, release_key, version, job_type, digest, definition_json, status, superseded_at)
      VALUES ($1, $2, '0.9', $3, $4, $5, 'superseded', now())`,
    [oldId, row.release_key, row.job_type, 'e'.repeat(64), JSON.stringify(row.definition_json)]);
    await api(server, `${ctx.base}/workflow-approvals/${ctx.approval.id}/revoke`, { method: 'POST', token: ctx.sponsor.token, body: {} });
    await db.query(`INSERT INTO workflow_approvals (id, project_id, release_id, release_digest, approved_by_user_id)
      VALUES ($1, $2, $3, $4, $5)`, [`wfa_${'e'.repeat(24)}`, ctx.project.id, oldId, 'e'.repeat(64), ctx.sponsor.user.id]);
    const list = await api(server, `${ctx.base}/workflow-releases`, { token: ctx.sponsor.token });
    const current = list.data.releases.find((r) => r.id === ctx.rel.id);
    expect(current.approval).toBeNull();
    expect(current.previousApproval).toMatchObject({ version: '0.9', digest: 'e'.repeat(64) });
    expect(list.data.releases.filter((r) => r.previousApproval)).toHaveLength(1);
  });

  it('treats changed workflow bytes as a different, unapproved release', () => {
    const real = release();
    const changed = buildRelease({
      key: real.key, version: real.version, title: real.title, jobType: real.jobType,
      handlerFiles: ['backend/seuratPipeline.js'], inputs: [], outputs: [], parameterSchema: {}, resources: {}, validation: [],
    });
    expect(changed.digest).not.toBe(real.digest);
    expect(changed.id).not.toBe(real.id);
  });
});

describe.skipIf(!CONFIGURED)('budgets and concurrency', () => {
  it('bounds trials per study regardless of new plans or request ids', async () => {
    const ctx = await setup({ study: { maxTrials: 1 } });
    expect((await submit(ctx, (await plan(ctx)).data, 'run-req-0001')).status).toBe(201);
    const second = await submit(ctx, (await plan(ctx, { clusterResolution: 0.8 })).data, 'run-req-0002');
    expect(second.status).toBe(429);
    expect(second.data).toMatchObject({ code: 'BUDGET_EXCEEDED', details: { budget: 'study-trials' } });
  });

  it('does not count a failed run as a trial, but bounds failures per study', async () => {
    const ctx = await setup({ study: { maxTrials: 2, maxOutstandingRuns: 1 } });
    const fail = (runId, code) => db.query(
      `UPDATE jobs SET status = 'failed', error_json = $2 WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)`,
      [runId, JSON.stringify({ code, message: 'failed' })]);
    const first = await submit(ctx, (await plan(ctx)).data, 'run-req-0001');
    expect(first.status).toBe(201);
    await fail(first.data.run.id, 'WORKFLOW_RUNTIME_MISMATCH');
    // An analysis failure has no result to select from either.
    const second = await submit(ctx, (await plan(ctx, { clusterResolution: 0.8 })).data, 'run-req-0002');
    expect(second.status).toBe(201);
    await fail(second.data.run.id, 'R_SEURAT_PIPELINE_FAILED');
    // A vetted handler explanation reaches the agent; anything else is generic.
    await db.query(`UPDATE jobs SET error_json = $2 WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)`,
      [first.data.run.id, JSON.stringify({ code: 'HANDLER_ERROR', message: 'A package this method needs is not installed on this computer.' })]);
    expect((await agent(ctx, `/runs/${first.data.run.id}`)).data.failure)
      .toEqual({ code: 'ANALYSIS_FAILED', message: 'A package this method needs is not installed on this computer.' });
    expect((await agent(ctx, `/runs/${second.data.run.id}`)).data.failure)
      .toEqual({ code: 'ANALYSIS_FAILED', message: expect.stringMatching(/project owner can read its log/) });
    // Two failures in a two-trial study: no more attempts.
    const third = await submit(ctx, (await plan(ctx, { clusterResolution: 1.2 })).data, 'run-req-0003');
    expect(third.status).toBe(429);
    expect(third.data).toMatchObject({ details: { budget: 'study-failures' } });
  });

  it('applies delegation outstanding and compute budgets', async () => {
    const ctx = await setup({ limits: { maxOutstandingRuns: 1 } });
    expect((await submit(ctx, (await plan(ctx)).data, 'run-req-0001')).status).toBe(201);
    const blocked = await submit(ctx, (await plan(ctx, { clusterResolution: 0.8 })).data, 'run-req-0002');
    expect(blocked.data.details.budget).toBe('delegation');
  });

  it('enforces a compute budget smaller than one run', async () => {
    const ctx = await setup({ limits: { maxOutstandingRuns: 2, maxReservedCpuSeconds: 100 } });
    const res = await submit(ctx, (await plan(ctx)).data, 'run-req-0001');
    expect(res.data.details.budget).toBe('delegation-compute');
    expect((await db.query('SELECT COUNT(*)::int AS n FROM jobs')).rows[0].n).toBe(0);
  });

  it("admits at most the sponsor's limit when two agents race", async () => {
    process.env.AGENT_MAX_OUTSTANDING_RUNS_PER_SPONSOR = '1';
    const ctx = await setup();
    const second = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token, body: { agentName: 'Runner 2', capabilities: ALL_CAPS, limits: { maxOutstandingRuns: 2 } },
    });
    const otherToken = second.data.credential.token;
    const [p1, p2] = [(await plan(ctx)).data, (await plan(ctx, { clusterResolution: 0.8 }, otherToken)).data];
    const results = await Promise.all([submit(ctx, p1, 'run-req-a001'), submit(ctx, p2, 'run-req-b001', otherToken)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 429]);
    expect((await db.query('SELECT COUNT(*)::int AS n FROM agent_runs')).rows[0].n).toBe(1);
  });

  it('admits concurrent identical submissions once', async () => {
    const ctx = await setup();
    const planned = (await plan(ctx)).data;
    const results = await Promise.all(Array.from({ length: 5 }, () => submit(ctx, planned, 'run-req-same')));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect((await db.query('SELECT COUNT(*)::int AS n FROM jobs')).rows[0].n).toBe(1);
    // The admitted run's reservation is visible before the next submission.
    const { budget } = (await api(server, '/api/automation/v1/context', { headers: { Authorization: `Bearer ${ctx.token}` } })).data;
    expect(budget.reservedCpuSeconds).toBeGreaterThan(0);
    expect(budget.remainingCpuSeconds).toBe(budget.maxReservedCpuSeconds - budget.reservedCpuSeconds);
  });

  it('gives back the unused reservation once a run ends, failed or not', async () => {
    const ctx = await setup({ limits: { maxOutstandingRuns: 2 } });
    const admitted = await submit(ctx, (await plan(ctx)).data, 'run-req-0001');
    const budgetNow = async () =>
      (await api(server, '/api/automation/v1/context', { headers: { Authorization: `Bearer ${ctx.token}` } })).data.budget;
    const held = await budgetNow();
    expect(held.reservedCpuSeconds).toBe(admitted.data.run.reservation.cpuSeconds);
    // The run held 1 CPU for 42 seconds, then failed.
    await db.query(
      `UPDATE jobs SET status = 'failed', started_at = now() - interval '42 seconds', completed_at = now()
        WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)`, [admitted.data.run.id]);
    const after = await budgetNow();
    expect(after.reservedCpuSeconds).toBe(42);
    expect(after.remainingCpuSeconds).toBe(after.maxReservedCpuSeconds - 42);
  });
});

describe.skipIf(!CONFIGURED)('revocation, dispatch recheck, and cancellation', () => {
  it('blocks admission after the approval is revoked', async () => {
    const ctx = await setup();
    const planned = (await plan(ctx)).data;
    await api(server, `${ctx.base}/workflow-approvals/${ctx.approval.id}/revoke`, { method: 'POST', token: ctx.sponsor.token, body: {} });
    expect((await submit(ctx, planned, 'run-req-0001')).data.code).toBe('RELEASE_NOT_APPROVED');
    expect((await agent(ctx, '/workflows')).data.releases).toEqual([]);
    expect((await agent(ctx, '/workflows')).data.note).toMatch(/No workflow release is approved/);
    // The agent can tell the study cannot run before it tries to plan.
    const [study] = (await agent(ctx, '/studies')).data.studies;
    expect(study).toMatchObject({ runnable: false, notRunnableReason: expect.stringMatching(/no longer approved/) });
    // The sponsor's activity log shows the refused attempt, not only successes.
    const { rows } = await db.query(
      "SELECT action, decision, reason_code FROM automation_audit_events WHERE actor_kind = 'agent' AND action LIKE 'refused.%'");
    expect(rows).toEqual([{ action: 'refused.workflow.execute-approved', decision: 'denied', reason_code: 'RELEASE_NOT_APPROVED' }]);
  });

  it('blocks admission when the sponsor loses write access after planning', async () => {
    const ctx = await setup();
    const planned = (await plan(ctx)).data;
    await db.query("UPDATE project_members SET role = 'viewer' WHERE user_id = $1", [ctx.sponsor.user.id]);
    expect((await submit(ctx, planned, 'run-req-0001')).data.code).toBe('SCOPE_DENIED');
  });

  it('cancels a queued agent job at claim time when authority is gone', async () => {
    for (const revoke of ['delegation', 'study', 'release']) {
      await db.resetSchemaForTests();
      const ctx = await setup();
      const run = (await submit(ctx, (await plan(ctx)).data, 'run-req-0001')).data.run;
      if (revoke === 'delegation') {
        await api(server, `${ctx.base}/agent-delegations/${ctx.delegation.id}/revoke`, { method: 'POST', token: ctx.sponsor.token, body: {} });
      } else if (revoke === 'study') {
        await api(server, `${ctx.base}/studies/${ctx.study.id}/close`, { method: 'POST', token: ctx.sponsor.token, body: {} });
      } else {
        await db.query(`UPDATE workflow_releases SET status = 'superseded', superseded_at = now()`);
      }
      const claimed = await db.claimNextJob('worker_agent_test', { leaseSeconds: 30 });
      expect(claimed, revoke).toBeNull();
      const { rows } = await db.query('SELECT status, error_json FROM jobs');
      expect(rows[0].status, revoke).toBe('canceled');
      expect(JSON.parse(rows[0].error_json).code).toBe('AGENT_AUTHORITY_REVOKED');
      const human = await api(server, `${ctx.base}/agent-runs`, { token: ctx.sponsor.token });
      expect(human.data.runs[0]).toMatchObject({ id: run.id, state: 'canceled' });
    }
  }, 30000);

  it('cancels its own queued run, retains the reservation, and quarantines late output', async () => {
    const ctx = await setup();
    const queued = (await submit(ctx, (await plan(ctx)).data, 'run-req-0001')).data.run;
    const canceled = await agent(ctx, `/runs/${queued.id}/cancel`, { method: 'POST', body: {} });
    expect(canceled.data.run).toMatchObject({ state: 'canceled', reservation: { cpuSeconds: 3600 } });

    const running = (await submit(ctx, (await plan(ctx, { clusterResolution: 0.8 })).data, 'run-req-0002')).data.run;
    const { rows: [job] } = await db.query('SELECT id FROM jobs WHERE id <> (SELECT job_id FROM agent_runs WHERE id = $1)', [queued.id]);
    await db.query(`UPDATE jobs SET status = 'running', started_at = now() WHERE id = $1`, [job.id]);
    expect((await agent(ctx, `/runs/${running.id}/cancel`, { method: 'POST', body: {} })).data.run.state).toBe('cancel_requested');
    await completeJob(job.id, ctx.project.id, ctx.sponsor.user.id);
    expect((await agent(ctx, `/runs/${running.id}`)).data.run.state).toBe('quarantined');
    const accept = await api(server, `${ctx.base}/agent-runs/${running.id}/accept`, {
      method: 'POST', token: ctx.sponsor.token, body: { expectedAcceptedRunId: null },
    });
    expect(accept.data.code).toBe('RESULT_NOT_ACCEPTABLE');
    // Trials and compute stay counted after cancellation.
    const study = await api(server, `${ctx.base}/studies/${ctx.study.id}`, { token: ctx.sponsor.token });
    expect(study.data.trials.map((t) => t.chosenParameters.clusterResolution)).toEqual([0.5, 0.8]);
  });

  it("lets a re-delegated agent of the same sponsor read, but not cancel, an earlier agent's run", async () => {
    const ctx = await setup();
    const run = (await submit(ctx, (await plan(ctx)).data, 'run-req-0001')).data.run;
    await db.query(
      `INSERT INTO agent_notebook_notes (id, project_id, delegation_id, agent_principal_id, sponsor_user_id, request_id,
         request_sha256, analysis_tab, body_markdown)
       SELECT 'nbn_' || repeat('c', 24), project_id, id, agent_principal_id, sponsor_user_id, 'note-req-0001', repeat('b', 64),
              'cluster', 'Resolution 0.5 looks right.'
         FROM agent_delegations WHERE id = $1`, [ctx.delegation.id]);
    await api(server, `${ctx.base}/agent-delegations/${ctx.delegation.id}/revoke`, { method: 'POST', token: ctx.sponsor.token, body: {} });
    const other = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token, body: { agentName: 'Successor', capabilities: ALL_CAPS },
    });
    const token = other.data.credential.token;
    expect((await agent(ctx, `/runs/${run.id}/cancel`, { method: 'POST', body: {} }, token)).status).toBe(404);
    const read = await agent(ctx, `/runs/${run.id}`, {}, token);
    expect(read.status).toBe(200);
    expect(read.data.run.madeByThisDelegation).toBe(false);
    const mine = await agent(ctx, '/runs?scope=mine', {}, token);
    expect(mine.data.runs.map((r) => r.id)).toContain(run.id);
    const context = await api(server, '/api/automation/v1/context', { headers: { Authorization: `Bearer ${token}` } });
    expect(context.data.earlierAgents).toEqual([expect.objectContaining({ displayName: 'Runner', runs: 1, notes: 1 })]);
    expect(context.data.rateLimit.requestsPerMinute).toBe(60);
    const notebook = await agent(ctx, '/notebook', {}, token);
    expect(JSON.stringify(notebook.data)).toContain('Resolution 0.5 looks right.');
  });

  it("does not let another sponsor's agent see a run", async () => {
    const ctx = await setup();
    const run = (await submit(ctx, (await plan(ctx)).data, 'run-req-0001')).data.run;
    const admin = await createUserWithToken({ email: 'other-sponsor@example.com' });
    await db.addProjectMember(ctx.project.id, admin.user.id, 'admin');
    const other = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: admin.token, body: { agentName: 'Other', capabilities: ALL_CAPS },
    });
    expect(other.status).toBe(201);
    const token = other.data.credential.token;
    expect((await agent(ctx, `/runs/${run.id}`, {}, token)).status).toBe(404);
    expect((await agent(ctx, `/runs/${run.id}/cancel`, { method: 'POST', body: {} }, token)).status).toBe(404);
  });
});

describe.skipIf(!CONFIGURED)('agent CLI journey', () => {
  it('lists, plans, submits twice without duplicating, and reads status', async () => {
    const { run, EXIT } = await import('../cli/cairn.mjs');
    const ctx = await setup();
    const env = { CAIRN_AGENT_TOKEN: ctx.token, CAIRN_URL: `http://127.0.0.1:${server.address().port}` };
    const invoke = async (argv) => {
      let out = '';
      const code = await run(argv, { env, stdout: { write: (c) => { out += c; return true; } }, stderr: { write: () => true } });
      return { code, data: out ? JSON.parse(out) : null };
    };
    const p = ['--project', ctx.project.id];
    expect((await invoke(['workflows', 'list', ...p])).data.releases).toHaveLength(1);
    const planned = await invoke(['plans', 'create', ...p, '--study', ctx.study.id, '--dataset', ctx.datasetId, '--choice', 'clusterResolution=1.2']);
    expect(planned.code).toBe(EXIT.OK);
    const submitArgs = ['runs', 'submit', ...p, '--plan', planned.data.id, '--digest', planned.data.digest];
    const first = await invoke(submitArgs);
    const rerun = await invoke(submitArgs);
    expect(rerun.data).toMatchObject({ replayed: true, run: { id: first.data.run.id } });
    expect((await invoke(['runs', 'status', ...p, first.data.run.id])).data.run.state).toBe('queued');
    expect((await invoke(['runs', 'list', ...p, '--mine'])).data.runs).toHaveLength(1);
    const outside = await invoke(['plans', 'create', ...p, '--study', ctx.study.id, '--dataset', ctx.datasetId, '--choice', 'clusterResolution=3']);
    expect(outside.code).toBe(EXIT.CONFLICT);
    expect((await db.query('SELECT COUNT(*)::int AS n FROM jobs')).rows[0].n).toBe(1);
  });
});

// The fake cluster is POSIX-only (see _fakeSlurm.js).
describe.skipIf(!CONFIGURED || !require('./_fakeSlurm').FAKE_SLURM_SUPPORTED)('Slurm target routing', () => {
  it('routes an agent run in a Slurm study to the cluster target and reports targets', async () => {
    const { installFakeSlurm } = require('./_fakeSlurm');
    const fake = installFakeSlurm();
    try {
      const ctx = await setup({ study: { executionTarget: 'slurm' } });
      expect(ctx.study.executionTarget).toBe('slurm');
      const planned = (await plan(ctx)).data;
      expect(planned.plan.executionTarget).toBe('slurm');
      const run = (await submit(ctx, planned, 'run-req-slurm1')).data.run;
      expect(run.executionTarget).toBe('slurm');
      expect((await db.query('SELECT execution_target FROM jobs')).rows[0].execution_target).toBe('slurm');

      const human = await api(server, `${ctx.base}/compute-targets`, { token: ctx.sponsor.token });
      expect(human.data.targets.map((t) => [t.name, t.available])).toEqual([['local', true], ['slurm', true]]);
      const agentView = await agent(ctx, '/targets');
      expect(agentView.data.targets[1].partitions.map((p) => p.name)).toContain('normal');
    } finally { fake.restore(); }
  });

  it('rejects a Slurm study when the target is unavailable', async () => {
    const ctx = await setup();
    const res = await api(server, `${ctx.base}/studies`, {
      method: 'POST', token: ctx.sponsor.token,
      body: { name: 'HPC', releaseId: ctx.rel.id, datasetIds: [ctx.datasetId], executionTarget: 'slurm' },
    });
    expect(res.status).toBe(409);
    expect(res.data.code).toBe('TARGET_UNAVAILABLE');
  });
});

describe.skipIf(!CONFIGURED)('composed follow-on studies', () => {
  const markers = () => currentReleases().find((r) => r.key === 'seurat-markers');

  async function acceptedClustering(ctx) {
    const planned = await plan(ctx, { clusterResolution: 0.8 });
    const run = await submit(ctx, planned.data, 'run-req-0001');
    const { rows: [job] } = await db.query('SELECT id FROM jobs WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.data.run.id]);
    const resultId = await completeJob(job.id, ctx.project.id, ctx.sponsor.user.id);
    const accepted = await api(server, `${ctx.base}/agent-runs/${run.data.run.id}/accept`, {
      method: 'POST', token: ctx.sponsor.token, body: { expectedAcceptedRunId: null } });
    expect(accepted.status).toBe(200);
    return { runId: run.data.run.id, resultId };
  }

  async function approveMarkers(ctx) {
    const rel = markers();
    const ok = await api(server, `${ctx.base}/workflow-releases/${rel.id}/approve`, {
      method: 'POST', token: ctx.sponsor.token, body: { digest: rel.digest } });
    expect(ok.status).toBe(201);
    return rel;
  }

  const createFollowOn = (ctx, body) => api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token, body });

  it('runs the marker workflow on the accepted clustering and accepts its artifact result', async () => {
    const ctx = await setup();
    const rel = await approveMarkers(ctx);
    const early = await createFollowOn(ctx, { name: 'Markers', releaseId: rel.id, sourceStudyId: ctx.study.id });
    expect(early.data.code).toBe('SOURCE_NOT_ACCEPTED');

    const { runId: sourceRunId, resultId } = await acceptedClustering(ctx);
    expect((await createFollowOn(ctx, { name: 'Markers', releaseId: rel.id, datasetIds: [ctx.datasetId] })).status).toBe(400);
    const created = await createFollowOn(ctx, {
      name: 'Markers', releaseId: rel.id, sourceStudyId: ctx.study.id,
      variations: { logfcThreshold: [0.25, 0.5] }, maxTrials: 2,
    });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    expect(created.data).toMatchObject({ sourceStudyId: ctx.study.id,
      inputs: [{ analysisObjectId: resultId, sourceRunId, datasetId: ctx.datasetId }] });

    const followOn = { ...ctx, study: created.data };
    const planned = await plan(followOn, { logfcThreshold: 0.5 });
    expect(planned.status, JSON.stringify(planned.data)).toBe(201);
    expect(planned.data.plan.release.key).toBe('seurat-markers');
    expect(planned.data.plan.parameters).toMatchObject({ logfcThreshold: 0.5, groupBy: 'seurat_clusters' });
    const run = await submit(followOn, planned.data, 'run-req-0101');
    expect(run.status, JSON.stringify(run.data)).toBe(201);
    const { rows: [job] } = await db.query('SELECT * FROM jobs WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.data.run.id]);
    // Dataset provenance stays in the plan; object-only R receipts require null.
    expect(job).toMatchObject({ job_type: 'deg.find_markers.v1', analysis_object_id: resultId, dataset_id: null });
    expect(planned.data.plan.inputs.datasetId).toBe(ctx.datasetId);

    // Simulate the worker recording the marker summary artifact.
    await db.query(`UPDATE jobs SET status = 'completed', completed_at = now() WHERE id = $1`, [job.id]);
    const results0 = await agent(ctx, `/runs/${run.data.run.id}/results`);
    expect(results0.data.run.state).toBe('quarantined');
    await db.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, created_by_user_id, artifact_type, name, storage_kind, metadata_json)
       VALUES ('art_markers1', $1, $2, $3, 'deg_summary', 'DEG summary', 'metadata_only', $4)`,
      [ctx.project.id, job.id, ctx.sponsor.user.id, JSON.stringify({ summary: { n_clusters: 9, n_markers: 90 } })]
    );
    const results = await agent(ctx, `/runs/${run.data.run.id}/results`);
    expect(results.data.result).toMatchObject({ artifactId: 'art_markers1', summary: { n_clusters: 9, n_markers: 90 } });
    const human = await api(server, `${ctx.base}/agent-runs`, { token: ctx.sponsor.token });
    expect(human.data.runs.find((r) => r.id === run.data.run.id).summary).toEqual({ n_clusters: 9, n_markers: 90 });

    const accepted = await api(server, `${ctx.base}/agent-runs/${run.data.run.id}/accept`, {
      method: 'POST', token: ctx.sponsor.token, body: { expectedAcceptedRunId: null } });
    expect(accepted.status, JSON.stringify(accepted.data)).toBe(200);
    const { rows: [acc] } = await db.query('SELECT * FROM result_acceptances WHERE run_id = $1', [run.data.run.id]);
    expect(acc).toMatchObject({ result_artifact_id: 'art_markers1', result_analysis_object_id: null });
  });

  it('refuses a source study of the wrong workflow and results the creator does not own', async () => {
    const ctx = await setup();
    const rel = await approveMarkers(ctx);
    await acceptedClustering(ctx);
    // A follow-on of a follow-on is not a clustering.
    const first = await createFollowOn(ctx, { name: 'Markers', releaseId: rel.id, sourceStudyId: ctx.study.id });
    const wrong = await createFollowOn(ctx, { name: 'Again', releaseId: rel.id, sourceStudyId: first.data.id });
    expect(wrong.data.code).toBe('INPUT_NOT_APPLICABLE');

    const other = await createUserWithToken({ email: 'analyst@example.com', displayName: 'Analyst' });
    await db.query("INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'analyst')", [ctx.project.id, other.user.id]);
    const notMine = await api(server, `${ctx.base}/studies`, { method: 'POST', token: other.token,
      body: { name: 'Mine', releaseId: rel.id, sourceStudyId: ctx.study.id } });
    expect(notMine.status).toBe(403);
  });

  it('builds on a person\'s own saved pipeline result without an agent study', async () => {
    const ctx = await setup();
    const rel = await approveMarkers(ctx);
    // The person ran the built-in pipeline themselves (no agent, no study).
    const ownId = `ao_${'d'.repeat(24)}`;
    await db.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type, display_name, metadata_json)
      VALUES ($1, $2, $3, 'seurat', 'Seurat pipeline result', '{}')`, [ownId, ctx.sponsor.user.id, ctx.project.id]);
    await db.query(`INSERT INTO jobs (id, owner_user_id, project_id, dataset_id, job_type, status, parameters_json, result_analysis_object_id, completed_at)
      VALUES ('job_own1', $1, $2, $3, 'seurat.pipeline.v1', 'completed', '{"clusterResolution":0.8}', $4, now())`,
    [ctx.sponsor.user.id, ctx.project.id, ctx.datasetId, ownId]);

    const listed = await api(server, `${ctx.base}/studies`, { token: ctx.sponsor.token });
    expect(listed.data.ownResults).toEqual([expect.objectContaining({ analysisObjectId: ownId, jobType: 'seurat.pipeline.v1', stopAfter: 'umap' })]);

    const both = await createFollowOn(ctx, { name: 'Both', releaseId: rel.id, sourceStudyId: ctx.study.id, sourceAnalysisObjectId: ownId });
    expect(both.status).toBe(400);
    const created = await createFollowOn(ctx, { name: 'Markers on mine', releaseId: rel.id, sourceAnalysisObjectId: ownId });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    expect(created.data).toMatchObject({ sourceStudyId: null,
      inputs: [{ analysisObjectId: ownId, sourceJobId: 'job_own1', datasetId: ctx.datasetId }] });
    const planned = await plan({ ...ctx, study: created.data }, {});
    expect(planned.status, JSON.stringify(planned.data)).toBe(201);
    expect(planned.data.plan.inputs.datasetId).toBe(ctx.datasetId);
    // Like any follow-on, the job reads only the object; R refuses a dataset binding.
    const run = await submit({ ...ctx, study: created.data }, planned.data, 'run-req-0301');
    expect(run.status, JSON.stringify(run.data)).toBe(201);
    const { rows: [job] } = await db.query('SELECT * FROM jobs WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.data.run.id]);
    expect(job).toMatchObject({ job_type: 'deg.find_markers.v1', analysis_object_id: ownId, dataset_id: null });

    // A stopped-early run has no clustering; another person's result is not theirs to build on.
    await db.query(`UPDATE jobs SET parameters_json = '{"stopAfter":"pca"}' WHERE id = 'job_own1'`);
    expect((await createFollowOn(ctx, { name: 'Early', releaseId: rel.id, sourceAnalysisObjectId: ownId })).data.code).toBe('INPUT_NOT_APPLICABLE');
    await db.query(`UPDATE jobs SET parameters_json = '{}' WHERE id = 'job_own1'`);
    const other = await createUserWithToken({ email: 'analyst2@example.com', displayName: 'Analyst' });
    await db.query("INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'analyst')", [ctx.project.id, other.user.id]);
    const notMine = await api(server, `${ctx.base}/studies`, { method: 'POST', token: other.token,
      body: { name: 'Mine', releaseId: rel.id, sourceAnalysisObjectId: ownId } });
    expect(notMine.status).toBe(403);
  });

  it('builds on a version the person saved from the live session, as the pipeline result it came from', async () => {
    const ctx = await setup();
    const rel = await approveMarkers(ctx);
    const pipelineId = `ao_${'e'.repeat(24)}`;
    const savedId = `ao_${'f'.repeat(24)}`;
    const strayId = `ao_${'c'.repeat(24)}`;
    await db.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, dataset_id, object_type, display_name, metadata_json)
      VALUES ($1, $2, $3, $4, 'seurat', 'Pipeline result', '{}')`, [pipelineId, ctx.sponsor.user.id, ctx.project.id, ctx.datasetId]);
    await db.query(`INSERT INTO jobs (id, owner_user_id, project_id, dataset_id, job_type, status, parameters_json, result_analysis_object_id, completed_at)
      VALUES ('job_pipe1', $1, $2, $3, 'seurat.pipeline.v1', 'completed', '{"clusterResolution":0.6}', $4, now() - interval '1 hour')`,
    [ctx.sponsor.user.id, ctx.project.id, ctx.datasetId, pipelineId]);
    // Labelled in the live session, then saved; and a save with no pipeline behind it.
    for (const [id, parent, job] of [[savedId, pipelineId, 'job_save1'], [strayId, null, 'job_save2']]) {
      await db.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, dataset_id, parent_object_id, object_type, display_name, metadata_json)
        VALUES ($1, $2, $3, $4, $5, 'seurat', 'Saved version', '{}')`, [id, ctx.sponsor.user.id, ctx.project.id, ctx.datasetId, parent]);
      // Like the real save job, it names no dataset; the saved version does.
      await db.query(`INSERT INTO jobs (id, owner_user_id, project_id, job_type, status, parameters_json, result_analysis_object_id, completed_at)
        VALUES ($1, $2, $3, 'checkpoint.save.v1', 'completed', '{}', $4, now())`,
      [job, ctx.sponsor.user.id, ctx.project.id, id]);
    }

    const listed = await api(server, `${ctx.base}/studies`, { token: ctx.sponsor.token });
    expect(listed.data.ownResults.map((o) => o.analysisObjectId)).toEqual([savedId, pipelineId]);
    expect(listed.data.ownResults[0]).toMatchObject({ jobType: 'seurat.pipeline.v1', savedVersion: true, resolution: 0.6 });

    const created = await createFollowOn(ctx, { name: 'Markers on labels', releaseId: rel.id, sourceAnalysisObjectId: savedId });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    expect(created.data.inputs).toEqual([expect.objectContaining({ analysisObjectId: savedId, sourceJobId: 'job_save1', datasetId: ctx.datasetId })]);
    expect((await createFollowOn(ctx, { name: 'Stray', releaseId: rel.id, sourceAnalysisObjectId: strayId })).data.code).toBe('INPUT_NOT_APPLICABLE');
  });
});

describe.skipIf(!CONFIGURED)('study selection rules', () => {
  it('recommends the finished trial the declared rule ranks first, without accepting it', async () => {
    const ctx = await setup({ study: { selectionRule: { metric: 'nClusters', goal: 'max' } } });
    expect(ctx.study.selectionRule).toEqual({ metric: 'nClusters', goal: 'max' });
    const bad = await api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token,
      body: { name: 'Bad', releaseId: ctx.rel.id, datasetIds: [ctx.datasetId], selectionRule: { metric: 'x; drop', goal: 'max' } } });
    expect(bad.status).toBe(400);

    const ids = [];
    for (const [i, value] of [[1, 0.5], [2, 1.2]]) {
      const planned = await plan(ctx, { clusterResolution: value });
      const run = await submit(ctx, planned.data, `run-req-000${i}`);
      ids.push(run.data.run.id);
      const { rows: [job] } = await db.query('SELECT job_id FROM agent_runs WHERE id = $1', [run.data.run.id]);
      const resultId = `ao_${String(i).repeat(24)}`;
      await db.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type, metadata_json) VALUES ($1, $2, $3, 'seurat', $4)`,
        [resultId, ctx.sponsor.user.id, ctx.project.id, JSON.stringify({ summary: { nClusters: i === 1 ? 7 : 11 } })]);
      await db.query(`UPDATE jobs SET status = 'completed', completed_at = now(), result_analysis_object_id = $2 WHERE id = $1`, [job.job_id, resultId]);
    }
    const study = await agent(ctx, `/studies/${ctx.study.id}`);
    expect(study.data.study.selection).toMatchObject({ runId: ids[1], value: 11, rule: { metric: 'nClusters', goal: 'max' } });
    expect(study.data.study.trials.map((t) => t.summary)).toEqual([{ nClusters: 7 }, { nClusters: 11 }]);
    expect(study.data.study.acceptedRunId).toBeNull();

    // Without results.read the agent sees the rule but not results or the pick.
    const limited = await api(server, `${ctx.base}/agent-delegations`, { method: 'POST', token: ctx.sponsor.token,
      body: { agentName: 'Planner', capabilities: ['workflow.plan'], limits: { maxOutstandingRuns: 1 } } });
    const view = await agent(ctx, `/studies/${ctx.study.id}`, {}, limited.data.credential.token);
    expect(view.data.study.selection).toEqual({ rule: { metric: 'nClusters', goal: 'max' } });
    expect(view.data.study.trials.every((t) => t.summary === null)).toBe(true);
  });
});

describe.skipIf(!CONFIGURED)('trusted method follow-on studies', () => {
  const crypto = require('crypto');
  const fs = require('fs');
  const { createJobWorker } = require('./jobWorker');
  const byKey = (key) => currentReleases().find((r) => r.key === key);
  const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

  async function acceptedClusteringWithCheckpoint(ctx) {
    const planned = await plan(ctx, { clusterResolution: 0.8 });
    const run = await submit(ctx, planned.data, 'run-req-0001');
    const { rows: [job] } = await db.query('SELECT id FROM jobs WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.data.run.id]);
    const resultId = await completeJob(job.id, ctx.project.id, ctx.sponsor.user.id);
    await db.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, result_analysis_object_id, created_by_user_id, artifact_type,
         storage_kind, storage_uri, checksum_sha256, size_bytes, status, metadata_json)
       VALUES ('art_ckpt1', $1, $2, $3, $4, 'checkpoint', 'local_internal', $5, $6, 10, 'available', '{}')`,
      [ctx.project.id, job.id, resultId, ctx.sponsor.user.id,
        storage.projectStorageFileKey(ctx.project.id, 'checkpoints', job.id, 'checkpoint.rds'), 'e'.repeat(64)]
    );
    const accepted = await api(server, `${ctx.base}/agent-runs/${run.data.run.id}/accept`, {
      method: 'POST', token: ctx.sponsor.token, body: { expectedAcceptedRunId: null } });
    expect(accepted.status).toBe(200);
    return resultId;
  }

  async function approve(ctx, rel) {
    const ok = await api(server, `${ctx.base}/workflow-releases/${rel.id}/approve`, {
      method: 'POST', token: ctx.sponsor.token, body: { digest: rel.digest } });
    expect(ok.status).toBe(201);
  }

  // Stands in for the sandbox broker: writes each declared output where the
  // broker would and reports the descriptors the real broker returns.
  function fakeSandbox(metrics) {
    const provider = storage.createLocalStorageProvider();
    return async (input) => {
      const workflowFiles = Object.entries(input.workflowOutputs).map(([port, output]) => {
        const body = output.type === 'metrics' ? JSON.stringify(metrics)
          : output.type === 'table' ? JSON.stringify([{ value: 'singlet', cells: 900 }]) : `rds:${port}`;
        const storageKey = `${input.outputStorageKey}-${output.name}`;
        fs.writeFileSync(provider.prepareWrite(storageKey), body);
        return { name: output.name, storageKey, sizeBytes: Buffer.byteLength(body), checksumSha256: sha(body) };
      });
      return { ok: true, saved: true, workflowFiles, scriptSha256: sha(input.script), profileId: input.profileId,
        checkpointChecksumSha256: input.checkpointChecksumSha256, sandboxImageDigest: `sha256:${'d'.repeat(64)}`,
        resourcePolicyVersion: 'expert-r-sandbox-policy.v3' };
    };
  }

  it('marks claimed agent jobs so the trust recheck cannot be skipped', async () => {
    const ctx = await setup();
    const run = (await submit(ctx, (await plan(ctx)).data, 'run-req-agent-flag')).data.run;
    const claimed = await db.claimNextJob('worker_agent_flag', { leaseSeconds: 30 });
    expect(claimed).toMatchObject({ agentRun: true });
    const { rows } = await db.query('SELECT job_id FROM agent_runs WHERE id = $1', [run.id]);
    expect(claimed.id).toBe(rows[0].job_id);
    await db.query("UPDATE jobs SET status = 'canceled', claim_token = NULL, worker_id = NULL WHERE id = $1", [claimed.id]);
    const input = await db.createProjectAnalysisObject(ctx.sponsor.user.id, ctx.project.id, {
      datasetId: ctx.datasetId, objectType: 'matrix', displayName: 'Human input',
    });
    const human = await db.createProjectJob(ctx.sponsor.user.id, ctx.project.id, {
      jobType: 'seurat.pipeline.v1', analysisObjectId: input.id, datasetId: ctx.datasetId, parameters: {},
    });
    const humanClaim = await db.claimNextJob('worker_agent_flag_2', { leaseSeconds: 30 });
    expect(humanClaim).toMatchObject({ id: human.id, agentRun: false });
  });

  it('accepts selection rules only on declared, non-inferential metrics', async () => {
    const ctx = await setup();
    await acceptedClusteringWithCheckpoint(ctx);
    const create = (body) => api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token, body });
    const pseudobulk = byKey('condition-pseudobulk');
    const library = byKey('pseudobulk-de');
    await approve(ctx, pseudobulk);
    await approve(ctx, library);
    const significant = await create({ name: 'Most significant', releaseId: pseudobulk.id, sourceStudyId: ctx.study.id,
      fixedParameters: { contrastId: 'contrast_aa' }, selectionRule: { metric: 'significantResultCount', goal: 'max' } });
    expect(significant.status).toBe(400);
    expect(significant.data).toMatchObject({ code: 'INVALID_INPUT' });
    expect(significant.data.error).toMatch(/inferential/);
    const totalSignificant = await create({ name: 'Most hits', releaseId: library.id, sourceStudyId: ctx.study.id,
      selectionRule: { metric: 'total_significant', goal: 'max' } });
    expect(totalSignificant.data.code).toBe('INVALID_INPUT');
    const undeclared = await create({ name: 'Undeclared', releaseId: pseudobulk.id, sourceStudyId: ctx.study.id,
      fixedParameters: { contrastId: 'contrast_aa' }, selectionRule: { metric: 'anything', goal: 'max' } });
    expect(undeclared.data.code).toBe('INVALID_INPUT');
    const clusters = await api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token, body: {
      name: 'Most clusters', releaseId: ctx.rel.id, datasetIds: [ctx.datasetId],
      variations: { clusterResolution: [0.5, 1.2] }, selectionRule: { metric: 'nClusters', goal: 'max' } } });
    expect(clusters.status, JSON.stringify(clusters.data)).toBe(201);
  });

  it('refuses studies that vary a contrast, grouping or population label (Q1)', async () => {
    const ctx = await setup();
    await acceptedClusteringWithCheckpoint(ctx);
    const create = (body) => api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token, body });
    const pseudobulk = byKey('condition-pseudobulk');
    const workbench = byKey('study-workbench');
    await approve(ctx, pseudobulk);
    await approve(ctx, workbench);
    const contrast = await create({ name: 'Contrast sweep', releaseId: pseudobulk.id, sourceStudyId: ctx.study.id,
      variations: { contrastId: ['contrast_aa', 'contrast_bb'] } });
    expect(contrast.data.code).toBe('PROTECTED_PARAMETER');
    for (const variations of [
      { contrastId: ['contrast_aa', 'contrast_bb'] },
      { groupMap: ['0=T;1=B', '0=B;1=T'] },
      { groupMap: ['*'] },
      { targetGroup: ['*'] },
      { conditionName: ['disease', 'control'] },
    ]) {
      const refused = await create({ name: 'Workbench sweep', releaseId: workbench.id, sourceStudyId: ctx.study.id,
        fixedParameters: { recipe: 'study_de' }, variations });
      expect(refused.data.code, JSON.stringify(variations)).toBe('PROTECTED_PARAMETER');
    }
    // A display gene panel stays agent-selectable.
    const panel = await create({ name: 'Gene panel', releaseId: workbench.id, sourceStudyId: ctx.study.id,
      fixedParameters: { recipe: 'study_expression' }, variations: { featureNames: ['*'] } });
    expect(panel.status, JSON.stringify(panel.data)).toBe(201);
    // Leaving the panel out keeps the release default instead of failing on '*'.
    const panelStudy = { ...ctx, study: panel.data };
    const withoutGenes = await plan(panelStudy, {});
    expect(withoutGenes.status, JSON.stringify(withoutGenes.data)).toBe(201);
    expect(withoutGenes.data.plan.parameters).not.toHaveProperty('featureNames');
    const withGenes = await plan(panelStudy, { featureNames: 'Atp4a,Muc6' });
    expect(withGenes.status, JSON.stringify(withGenes.data)).toBe(201);
    expect(withGenes.data.plan.parameters.featureNames).toBe('Atp4a,Muc6');
  });

  it('fixes design choices, runs the pinned method, records a loadable result, and chains', async () => {
    const ctx = await setup();
    const sourceResult = await acceptedClusteringWithCheckpoint(ctx);
    const subset = byKey('subset-cells');
    await approve(ctx, subset);
    const create = (body) => api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token, body });

    const protectedVariation = await create({ name: 'Subset', releaseId: subset.id, sourceStudyId: ctx.study.id,
      variations: { column: ['seurat_clusters', 'cell_type'] } });
    expect(protectedVariation.data.code).toBe('PROTECTED_PARAMETER');
    const badText = await create({ name: 'Subset', releaseId: subset.id, sourceStudyId: ctx.study.id,
      fixedParameters: { values: 'singlet"); q("' } });
    expect(badText.data.code).toBe('INVALID_PARAMETER');

    const created = await create({ name: 'Remove doublets', releaseId: subset.id, sourceStudyId: ctx.study.id,
      fixedParameters: { column: 'scDblFinder.class', values: 'singlet', mode: 'keep', 'min-cells': 10 },
      maxTrials: 2, selectionRule: { metric: 'cells_after', goal: 'max' } });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    const followOn = { ...ctx, study: created.data };
    const planned = await plan(followOn, {});
    expect(planned.status, JSON.stringify(planned.data)).toBe(201);
    expect(planned.data.plan.parameters).toMatchObject({ method: 'subset-cells', values: { 'min-cells': 10, values: 'singlet' } });
    const run = await submit(followOn, planned.data, 'run-req-0201');
    expect(run.status, JSON.stringify(run.data)).toBe(201);
    const { rows: [queued] } = await db.query('SELECT * FROM jobs WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.data.run.id]);
    expect(queued).toMatchObject({ job_type: 'trusted.method.v1', analysis_object_id: sourceResult });

    const runExpertSandbox = fakeSandbox({ cells_before: 1000, cells_after: 900, cells_removed: 100, fraction_kept: 0.9, values_not_found: 0 });
    const worker = createJobWorker({ db, runExpertSandbox, callR: attestingCallR, logger: { info() {}, warn() {}, error() {}, log() {} } });
    await worker.runOnce();
    const { rows: [done] } = await db.query('SELECT * FROM jobs WHERE id = $1', [queued.id]);
    expect(done.status, done.error_json).toBe('completed');
    const { rows: artifacts } = await db.query('SELECT artifact_type, result_analysis_object_id FROM job_artifacts WHERE job_id = $1 ORDER BY artifact_type', [queued.id]);
    expect(artifacts.map((a) => a.artifact_type)).toEqual(['checkpoint', 'trusted_method_output', 'trusted_method_output', 'trusted_method_summary']);
    expect(artifacts[0].result_analysis_object_id).toBe(done.result_analysis_object_id);

    const results = await agent(ctx, `/runs/${run.data.run.id}/results`);
    expect(results.data.run.state).toBe('candidate_ready');
    expect(results.data.result.summary).toEqual({ cells_after: 900, cells_removed: 100 });
    const study = await api(server, `${ctx.base}/studies/${created.data.id}`, { token: ctx.sponsor.token });
    expect(study.data.selection).toMatchObject({ runId: run.data.run.id, value: 900 });

    // Accepting the subset lets a second method build on it.
    const accepted = await api(server, `${ctx.base}/agent-runs/${run.data.run.id}/accept`, {
      method: 'POST', token: ctx.sponsor.token, body: { expectedAcceptedRunId: null } });
    expect(accepted.status, JSON.stringify(accepted.data)).toBe(200);
    const recluster = byKey('recluster-integrate');
    await approve(ctx, recluster);
    const next = await create({ name: 'Re-cluster', releaseId: recluster.id, sourceStudyId: created.data.id,
      variations: { resolution: [0.4, 0.8] } });
    expect(next.status, JSON.stringify(next.data)).toBe(201);
    expect(next.data.inputs[0].analysisObjectId).toBe(done.result_analysis_object_id);
    // The second method's job loads the subset, stored in the first job's artifacts folder.
    const loaded = await db.resolveCheckpointArtifact(done.result_analysis_object_id, ctx.project.id);
    expect(loaded.internalStorageKey).toBe(storage.projectStorageFileKey(ctx.project.id, 'artifacts', queued.id, 'trusted-method-analysis.rds'));
  });

  it('will not run a job whose method bytes no longer match', async () => {
    const ctx = await setup();
    await acceptedClusteringWithCheckpoint(ctx);
    const subset = byKey('subset-cells');
    await approve(ctx, subset);
    const created = await api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token,
      body: { name: 'Subset', releaseId: subset.id, sourceStudyId: ctx.study.id } });
    const planned = await plan({ ...ctx, study: created.data }, {});
    const run = await submit({ ...ctx, study: created.data }, planned.data, 'run-req-0301');
    const { rows: [queued] } = await db.query('SELECT * FROM jobs WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.data.run.id]);
    const tampered = { ...JSON.parse(queued.parameters_json), methodSourceSha256: '0'.repeat(64) };
    await db.query('UPDATE jobs SET parameters_json = $2 WHERE id = $1', [queued.id, JSON.stringify(tampered)]);
    const runExpertSandbox = vi.fn();
    await createJobWorker({ db, runExpertSandbox, callR: attestingCallR, logger: { info() {}, warn() {}, error() {}, log() {} } }).runOnce();
    const { rows: [failed] } = await db.query('SELECT status FROM jobs WHERE id = $1', [queued.id]);
    expect(failed.status).toBe('failed');
    expect(runExpertSandbox).not.toHaveBeenCalled();
  });
});

describe.skipIf(!CONFIGURED)('multi-sample studies', () => {
  it('pins every sample, fixes the sheet, and plans only on the primary sample', async () => {
    const ctx = await setup();
    const second = 'ds_fedcba9876543210';
    await db.query(
      `INSERT INTO datasets (id, project_id, owner_user_id, created_by_user_id, original_filename, internal_storage_key,
         file_type, file_size_bytes, sha256, upload_status, validation_status)
       VALUES ($1, $2, $3, $3, 'case.h5', $4, 'tenx_h5', 100, $5, 'uploaded', 'valid')`,
      [second, ctx.project.id, ctx.sponsor.user.id, storage.projectStorageFileKey(ctx.project.id, 'datasets', second, 'case.h5'), 'c'.repeat(64)]
    );
    const rel = currentReleases().find((r) => r.key === 'seurat-multisample');
    await api(server, `${ctx.base}/workflow-releases/${rel.id}/approve`, { method: 'POST', token: ctx.sponsor.token, body: { digest: rel.digest } });
    const samples = [
      { datasetId: ctx.datasetId, sampleName: 'ctrl1', conditionName: 'control', donorCode: 'D1' },
      { datasetId: second, sampleName: 'case1', conditionName: 'disease', donorCode: 'D2' },
    ];
    const create = (body) => api(server, `${ctx.base}/studies`, { method: 'POST', token: ctx.sponsor.token, body });
    expect((await create({ name: 'Multi', releaseId: rel.id, datasetIds: [ctx.datasetId, second] })).status).toBe(400);
    expect((await create({ name: 'Multi', releaseId: rel.id, datasetIds: [ctx.datasetId], fixedParameters: { samples } })).status).toBe(400);
    expect((await create({ name: 'Multi', releaseId: rel.id, datasetIds: [ctx.datasetId, second],
      variations: { samples: [samples] } })).data.code).toBe('PROTECTED_PARAMETER');
    const created = await create({ name: 'Multi', releaseId: rel.id, datasetIds: [ctx.datasetId, second],
      fixedParameters: { samples }, variations: { clusterResolution: [0.5, 1] } });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    const study = { ...ctx, study: created.data };
    const wrong = await agent(study, '/plans', { method: 'POST', body: { studyId: created.data.id, datasetId: second, choices: {} } });
    expect(wrong.data.code).toBe('STUDY_AMENDMENT_REQUIRED');
    const planned = await plan(study, { clusterResolution: 1 });
    expect(planned.status, JSON.stringify(planned.data)).toBe(201);
    expect(planned.data.plan.parameters.samples.map((s) => s.sampleName)).toEqual(['ctrl1', 'case1']);
    const run = await submit(study, planned.data, 'run-req-0401');
    expect(run.status, JSON.stringify(run.data)).toBe(201);
    const { rows: [job] } = await db.query('SELECT * FROM jobs WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.data.run.id]);
    expect(job).toMatchObject({ job_type: 'seurat.multisample.v1', dataset_id: ctx.datasetId });

    // A changed second sample blocks planning and admission of further trials.
    const pending = await plan(study, { clusterResolution: 0.5 });
    expect(pending.status).toBe(201);
    await db.query("UPDATE datasets SET sha256 = $2 WHERE id = $1", [second, 'f'.repeat(64)]);
    expect((await plan(study, { clusterResolution: 0.5 })).data.code).toBe('INPUT_CHANGED');
    expect((await submit(study, pending.data, 'run-req-0402')).data.code).toBe('INPUT_CHANGED');
  });
});

describe.skipIf(!CONFIGURED)('run figures and tables for people and reports', () => {
  const crypto = require('crypto');
  const fs = require('fs');
  const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

  async function finishedRunWithArtifact(ctx, { artifactType, mimeType, metadata, body }) {
    const run = (await submit(ctx, (await plan(ctx)).data, 'run-req-0001')).data.run;
    const { rows: [job] } = await db.query('SELECT job_id FROM agent_runs WHERE id = $1', [run.id]);
    await completeJob(job.job_id, ctx.project.id, ctx.sponsor.user.id);
    const key = storage.projectStorageFileKey(ctx.project.id, 'artifacts', job.job_id, 'result.bin');
    fs.writeFileSync(storage.createLocalStorageProvider().prepareWrite(key), body);
    await db.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, created_by_user_id, artifact_type, mime_type, storage_kind, storage_uri,
         checksum_sha256, size_bytes, status, metadata_json)
       VALUES ('art_0123abcd', $1, $2, $3, $4, $5, 'local_internal', $6, $7, $8, 'available', $9)`,
      [ctx.project.id, job.job_id, ctx.sponsor.user.id, artifactType, mimeType, key, sha(body), Buffer.byteLength(body),
        JSON.stringify(metadata)]);
    return run;
  }

  it('lets a later agent of the same sponsor cite a figure run in a report, and shows it to the reviewer', async () => {
    const ctx = await setup();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7xkAAAAASUVORK5CYII=', 'base64');
    const bundle = JSON.stringify({ schema: 'cairn.standard-figure.v1', png: png.toString('base64'), svg: '<svg/>', pdf: '' });
    const run = await finishedRunWithArtifact(ctx, {
      artifactType: 'exploration_summary', mimeType: 'application/vnd.cairn.figure+json',
      metadata: { kind: 'standard_figure' }, body: bundle,
    });
    const writer = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token, body: { agentName: 'Writer', capabilities: ['metadata.read', 'results.read', 'report.write'] },
    });
    const token = writer.data.credential.token;
    const report = await agent(ctx, '/reports', { method: 'POST', body: { requestId: 'req-report-0001', title: 'Stomach atlas' } }, token);
    expect(report.status, JSON.stringify(report.data)).toBe(201);
    const section = await agent(ctx, `/reports/${report.data.report.id}/sections`, { method: 'POST', body: {
      requestId: 'req-section-0001', key: 'figures', heading: 'Figures', body: 'The UMAP.',
      figures: [{ agentRunId: run.id, caption: 'UMAP of 21 clusters' }],
    } }, token);
    expect(section.status, JSON.stringify(section.data)).toBe(201);
    expect(section.data.section.figures).toEqual([expect.objectContaining({
      agentRunId: run.id, caption: 'UMAP of 21 clusters', checksumSha256: sha(bundle),
      release: expect.objectContaining({ key: ctx.rel.key }),
    })]);
    const notFigure = await agent(ctx, `/reports/${report.data.report.id}/sections`, { method: 'POST', body: {
      requestId: 'req-section-0002', key: 'bad', heading: 'Bad', body: 'x', figures: [{ agentRunId: `run_${'0'.repeat(24)}` }],
    } }, token);
    expect(notFigure.status).toBe(404);

    const human = await api(server, `${ctx.base}/agent-reports/${report.data.report.id}`, { token: ctx.sponsor.token });
    expect(human.data.report.sections[0].figures[0].agentRunId).toBe(run.id);
    const image = await fetch(`http://127.0.0.1:${server.address().port}${ctx.base}/agent-runs/${run.id}/figure.png`, {
      headers: { Cookie: `${config.sessionCookieName()}=${encodeURIComponent(ctx.sponsor.token)}` },
    });
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer()).equals(png)).toBe(true);
    const exported = await api(server, `${ctx.base}/agent-reports/${report.data.report.id}/export`, { token: ctx.sponsor.token });
    expect(JSON.stringify(exported.data)).toContain(`approved run ${run.id}`);
  });

  it('gives an agent the summary and named tables of a figure run, and puts a failure first', async () => {
    const ctx = await setup();
    const rows = Array.from({ length: 2500 }, (_, i) => [`s${i % 16}`, 'CTRL', `pop${i % 17}`, 'ISG15', i / 100]);
    const bundle = JSON.stringify({ schema: 'cairn.standard-figure.v1', png: '', svg: '<svg/>', pdf: '',
      tables: { expression: { columns: ['sample', 'condition', 'group', 'gene', 'mean_log_expression'], rows } } });
    const run = await finishedRunWithArtifact(ctx, {
      artifactType: 'exploration_summary', mimeType: 'application/vnd.cairn.figure+json', body: bundle,
      metadata: { kind: 'standard_figure', summary: { recipe: 'study_expression', features: ['ISG15'], missingFeatures: ['NOPE'],
        investigation: { populations: 'cell_type', tables: { expression: { rows: 2500, columns: ['sample'] } } } } },
    });
    // A figure run's result is its artifact; it saves no analysis object.
    await db.query('UPDATE jobs SET result_analysis_object_id = NULL WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)', [run.id]);
    const reader = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token, body: { agentName: 'Reader', capabilities: [...ALL_CAPS, 'results.inspect'], disclosureProfile: 'labels' },
    });
    const token = reader.data.credential.token;
    const inspected = await agent(ctx, `/runs/${run.id}/inspection`, {}, token);
    expect(inspected.status, JSON.stringify(inspected.data)).toBe(200);
    expect(inspected.data.summary).toMatchObject({ recipe: 'study_expression', missingFeatures: ['NOPE'] });
    expect(inspected.data.artifacts[0]).toMatchObject({ tableAvailable: true, tables: [{ name: 'expression', rows: 2500 }] });
    expect(inspected.data.readable.tables).toEqual([{ artifactId: 'art_0123abcd', type: 'exploration_summary', table: 'expression', rows: 2500 }]);
    // Pages of up to 2000 rows, past the old 3000-row bundle ceiling.
    const page = await agent(ctx, `/runs/${run.id}/artifacts/art_0123abcd?table=expression&offset=2000&limit=2000`, {}, token);
    expect(page.status, JSON.stringify(page.data)).toBe(200);
    expect(page.data).toMatchObject({ totalRows: 2500, hasMore: false });
    expect(page.data.rows).toHaveLength(500);

    await db.query(`UPDATE jobs SET status = 'failed', error_json = $2 WHERE id = (SELECT job_id FROM agent_runs WHERE id = $1)`,
      [run.id, JSON.stringify({ code: 'EXPLORATION_TABLE_TOO_LARGE', message: 'x' })]);
    const status = await agent(ctx, `/runs/${run.id}`);
    expect(status.data).toMatchObject({ state: 'failed', failure: { code: 'EXPLORATION_TABLE_TOO_LARGE' } });
    expect(status.data.next).toMatch(/does not use up a trial/);
  });

  it('lets an agent read an approved method\'s JSON outputs and checks values it cites from them', async () => {
    const ctx = await setup();
    const table = JSON.stringify([
      { cluster: '9', gene: 'IFIT3', logFC: 7.5122, FDR: 0.001 },
      { cluster: '9', gene: 'ISG15', logFC: 5.1, FDR: 0.01 },
    ]);
    const run = await finishedRunWithArtifact(ctx, {
      artifactType: 'trusted_method_output', mimeType: 'application/json', body: table,
      metadata: { port: 'top-genes', outputType: 'table' },
    });
    const writer = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token,
      body: { agentName: 'Reader', capabilities: [...ALL_CAPS, 'results.inspect', 'report.write'], disclosureProfile: 'labels' },
    });
    const token = writer.data.credential.token;
    const inspected = await agent(ctx, `/runs/${run.id}/inspection`, {}, token);
    expect(inspected.status, JSON.stringify(inspected.data)).toBe(200);
    expect(inspected.data.artifacts).toEqual(expect.arrayContaining([expect.objectContaining({ output: 'top-genes' })]));
    const page = await agent(ctx, `/runs/${run.id}/artifacts/art_0123abcd?sort=FDR:asc`, {}, token);
    expect(page.status, JSON.stringify(page.data)).toBe(200);
    expect(page.data).toMatchObject({ columns: ['cluster', 'gene', 'logFC', 'FDR'], groupColumn: 'cluster', totalRows: 2 });
    expect(page.data.rows[0]).toEqual(['9', 'IFIT3', 7.5122, 0.001]);

    const finding = (requestId, value) => agent(ctx, '/ledger', { method: 'POST', body: {
      requestId, kind: 'finding', tab: 'deg', title: 'IFIT3 is up', statement: 'IFIT3 is the strongest gene in cluster 9.',
      confidence: 'medium', sampleSupport: 'all',
      evidence: [{ runId: run.id, file: 'top-genes', locator: 'row gene=IFIT3, column logFC', value }],
    } }, token);
    const wrong = await finding('ledger-0000101', '1.0');
    expect(wrong.status, JSON.stringify(wrong.data)).toBe(409);
    expect(wrong.data).toMatchObject({ code: 'EVIDENCE_VALUE_MISMATCH', details: { found: '7.5122' } });
    const right = await finding('ledger-0000102', '7.5122');
    expect(right.status, JSON.stringify(right.data)).toBe(201);
    expect(right.data.entry.evidence[0].valueCheck).toBe('matched');
  });

  it('pages, filters and sorts a run table for a person and for an agent', async () => {
    const ctx = await setup();
    const csv = 'gene,cluster,avg_log2FC,p_val_adj\nA,0,1.5,0.01\nB,0,3.2,0.0001\nC,1,2.0,0.5\nD,1,0.4,1e-10\n';
    const run = await finishedRunWithArtifact(ctx, { artifactType: 'deg_markers', mimeType: 'text/csv', metadata: {}, body: csv });
    const page = await api(server, `${ctx.base}/agent-runs/${run.id}/table?group=1&sort=p_val_adj:asc`, { token: ctx.sponsor.token });
    expect(page.status, JSON.stringify(page.data)).toBe(200);
    expect(page.data).toMatchObject({ type: 'deg_markers', groups: ['0', '1'], totalRows: 2 });
    expect(page.data.rows.map((r) => r[0])).toEqual(['D', 'C']);
    const sorted = await api(server, `${ctx.base}/agent-runs/${run.id}/table?sort=avg_log2FC`, { token: ctx.sponsor.token });
    expect(sorted.data.rows.map((r) => r[0])).toEqual(['B', 'C', 'A', 'D']);
    const bad = await api(server, `${ctx.base}/agent-runs/${run.id}/table?sort=nope`, { token: ctx.sponsor.token });
    expect(bad.status).toBe(400);
  });
});

describe.skipIf(!CONFIGURED)('open development mode', () => {
  it('approves every method, grants every capability and lets the agent set up its own study', async () => {
    const ctx = await setup({ limits: { maxOutstandingRuns: 1 } });
    // Closed: an agent cannot create a study.
    const refused = await agent(ctx, '/studies', { method: 'POST', body: { name: 'x', releaseId: ctx.rel.key, datasetIds: [ctx.datasetId] } });
    expect(refused.data.code).toBe('HUMAN_ACTOR_REQUIRED');

    process.env.CAIRN_OPEN_DEVELOPMENT = '1';
    try {
      const context = await api(server, '/api/automation/v1/context', { headers: { Authorization: `Bearer ${ctx.token}` } });
      expect(context.data.delegation.capabilities).toEqual(expect.arrayContaining(['development.executeCandidate', 'proposal.create', 'report.write']));
      expect(context.data.delegation.policy.maxOutstandingRuns).toBe(10);
      const code = await agent(ctx, '/verified-code');
      expect(code.status, JSON.stringify(code.data)).toBe(200);
      expect(code.data.entries.length).toBeGreaterThan(5);
      expect(code.data.entries.every((entry) => entry.approvedForProject)).toBe(true);
      expect(code.data.entries[0].parameters.some((p) => p.default !== undefined)).toBe(true);
      const spatial = code.data.entries.find((entry) => entry.key === 'spatial-seurat');
      expect(spatial?.parameters.map((p) => p.key)).toEqual(expect.arrayContaining(['samples', 'binSizeUm']));

      const created = await agent(ctx, '/studies', { method: 'POST', body: {
        name: 'Agent sweep', releaseId: ctx.rel.key, datasetIds: [ctx.datasetId],
        fixedParameters: { minCells: 3 }, variations: { clusterResolution: [0.4, 0.6] },
      } });
      expect(created.status, JSON.stringify(created.data)).toBe(201);
      expect(created.data.study.createdByUserId ?? ctx.sponsor.user.id).toBe(ctx.sponsor.user.id);
      const planned = await agent(ctx, '/plans', { method: 'POST', body: { studyId: created.data.study.id, choices: { clusterResolution: 0.4 } } });
      expect(planned.status, JSON.stringify(planned.data)).toBe(201);

      const audit = await api(server, `${ctx.base}/automation-audit`, { token: ctx.sponsor.token });
      expect(audit.data.events.find((e) => e.action === 'study.created' && e.actor.kind === 'agent')).toBeTruthy();
    } finally {
      delete process.env.CAIRN_OPEN_DEVELOPMENT;
    }
  });
});
