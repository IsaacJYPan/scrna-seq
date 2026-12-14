/**
 * Agent sandboxes (isolated development) and agent-drafted reports.
 *
 * Real Express + PostgreSQL. The Expert R broker is a stub that only reports
 * its environment; tests complete sandbox jobs the way the worker does, with a
 * real tar.gz output bundle in durable storage.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { localTarCommand } = require('./localTar');
const config = require('./config');
const db = require('./pgDatabase');
const storage = require('./storage');
const { EXPERT_R_PROFILE, allocateExpertRBundleStorageKey } = require('./expertR');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');
const { environmentFixture } = require('./_r-environment-test-utils');
const { environmentBytes } = require('./rEnvironment');

const CONFIGURED = config.hasPostgresConnection();
const ENV_KEYS = ['APP_DEPLOYMENT_MODE', 'EXPERT_R_ENABLED', 'EXPERT_R_SANDBOX_URL', 'EXPERT_R_SANDBOX_TOKEN',
  'EXPERT_R_ACCESS_POLICY', 'DISABLE_RATE_LIMIT'];
const saved = {};
const CAPS = ['metadata.read', 'results.read', 'development.executeCandidate', 'report.write', 'run.cancelOwn'];
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4d60000000049454e44ae426082', 'hex');
const SCRIPT = `# ---- Load ----
stopifnot(inherits(obj, "Seurat"))
# ---- Cluster ----
obj <- tryCatch(FindClusters(obj, resolution = 0.5), error = function(e) stop(e))
write_table(data.frame(cluster = 1:2), "clusters.csv")
save_figure(DimPlot(obj), "umap.png")
`;

let server;
let broker;
const provider = storage.createLocalStorageProvider();

beforeAll(async () => {
  if (!CONFIGURED) return;
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  broker = http.createServer((req, res) => {
    if (req.url === '/environment' && req.headers.authorization === `Bearer ${'a'.repeat(64)}`) {
      res.end(JSON.stringify(environmentFixture('f').manifest));
      return;
    }
    res.statusCode = 404; res.end();
  });
  await new Promise((resolve) => broker.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, {
    APP_DEPLOYMENT_MODE: 'private', EXPERT_R_ENABLED: 'true',
    EXPERT_R_SANDBOX_URL: `http://127.0.0.1:${broker.address().port}`, EXPERT_R_SANDBOX_TOKEN: 'a'.repeat(64),
    DISABLE_RATE_LIMIT: 'true',
  });
  delete process.env.EXPERT_R_ACCESS_POLICY;
  server = await startServer();
});

afterAll(async () => {
  if (!CONFIGURED) return;
  if (server) await new Promise((resolve) => server.close(resolve));
  if (broker) await new Promise((resolve) => broker.close(resolve));
  await db.close();
  for (const key of ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
});

beforeEach(async () => {
  if (!CONFIGURED) return;
  await db.resetSchemaForTests();
});

async function seedCheckpoint(userId, projectId, objectId) {
  const job = await db.createProjectJob(userId, projectId, { jobType: 'generic', analysisObjectId: objectId });
  const claim = await db.claimNextJob('seed-worker', { allowedJobTypes: ['generic'], leaseSeconds: 30 });
  const artifact = await db.createCheckpointArtifactForJobByWorker(job.id, 'seed-worker', claim.claimToken, {
    artifactType: 'checkpoint', resultAnalysisObjectId: objectId,
    internalStorageKey: `projects/${projectId}/checkpoints/${job.id}/checkpoint.rds`,
    checksumSha256: 'c'.repeat(64), sizeBytes: 2048,
  });
  await db.completeJobByWorker(job.id, 'seed-worker', claim.claimToken);
  return artifact;
}

async function setup({ caps = CAPS, limits = { maxOutstandingRuns: 2 }, sandbox = {} } = {}) {
  const sponsor = await createUserWithToken({ email: 'sponsor@example.com', displayName: 'Sponsor' });
  const org = await db.createOrganizationForUser(sponsor.user.id, { name: 'Lab' });
  const project = await db.createProjectForUser(sponsor.user.id, { organizationId: org.id, name: 'PBMC' });
  const object = await db.createProjectAnalysisObject(sponsor.user.id, project.id, { objectType: 'seurat', displayName: 'Clustered PBMC' });
  await seedCheckpoint(sponsor.user.id, project.id, object.id);
  await db.setExpertRExecutorByEmail(sponsor.user.email, true);
  const base = `/api/projects/${project.id}`;
  const created = await api(server, `${base}/agent-sandboxes`, {
    method: 'POST', token: sponsor.token,
    body: { name: 'Marker exploration', objective: 'Find marker genes', analysisObjectIds: [object.id], maxRuns: 3, ...sandbox },
  });
  expect(created.status, JSON.stringify(created.data)).toBe(201);
  const delegation = await api(server, `${base}/agent-delegations`, {
    method: 'POST', token: sponsor.token, body: { agentName: 'Analyst agent', capabilities: caps, limits },
  });
  expect(delegation.status, JSON.stringify(delegation.data)).toBe(201);
  const token = delegation.data.credential.token;
  const agent = (p, options = {}) => api(server, `/api/automation/v1/projects/${project.id}${p}`, {
    ...options, headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  return { sponsor, project, object, base, sandbox: created.data.sandbox, agent, delegation: delegation.data.delegation };
}

const REASON = 'No verified entry covers this step: checked seurat-markers and gene-figures.';

function submit(ctx, requestId = 'req-sandbox-0001', extra = {}) {
  return ctx.agent(`/sandboxes/${ctx.sandbox.id}/runs`, {
    method: 'POST', body: { requestId, title: 'Cluster and plot', script: SCRIPT, reason: REASON, tab: 'cluster', ...extra },
  });
}

// Completes a claimed sandbox job like the worker: real tar.gz bundle in storage.
async function completeSandboxJob(ctx, jobId, files, { onClaim, policy = 'expert-r-sandbox-policy.v3' } = {}) {
  const claim = await db.claimNextJob('sandbox-worker', { allowedJobTypes: ['expert.r.v1'], leaseSeconds: 30 });
  expect(claim?.id).toBe(jobId);
  if (onClaim) await onClaim(claim);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-'));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  const archive = path.join(dir, '..', `${path.basename(dir)}.tar.gz`);
  const tar = localTarCommand('create', archive, dir);
  execFileSync('tar', tar.args, { cwd: tar.cwd });
  const key = allocateExpertRBundleStorageKey(ctx.project.id, jobId);
  const stored = await provider.putFileFromPath(archive, key);
  const listed = Object.entries(files).map(([name, content]) => ({
    name, sizeBytes: Buffer.byteLength(content), checksumSha256: crypto.createHash('sha256').update(content).digest('hex'),
  }));
  const checkpoint = await db.resolveCheckpointArtifact(ctx.object.id, ctx.project.id);
  const privateInputs = (await db.getExpertRPrivateInputsForJobByWorker(jobId, 'sandbox-worker', claim.claimToken))
    .map((input) => ({ id: input.id, sizeBytes: input.sizeBytes, checksumSha256: input.checksumSha256 }));
  const provenance = { environment: claim.parameters.environment, packageProfileId: EXPERT_R_PROFILE.id,
    sandboxImageDigest: claim.parameters.environment.imageDigest,
    resourcePolicyVersion: policy, scriptSha256: claim.parameters.scriptSha256,
    input: { analysisObjectId: ctx.object.id, checkpointArtifactId: checkpoint.checkpointArtifactId,
      checkpointChecksumSha256: checkpoint.checksumSha256, checkpointSizeBytes: checkpoint.sizeBytes, privateInputs } };
  const environment = claim.parameters.environment;
  const environmentKey = `${key}.environment.json`;
  const environmentFile = path.join(dir, '..', `${path.basename(dir)}.env.json`);
  fs.writeFileSync(environmentFile, environmentBytes(environmentFixture('f').manifest));
  const storedEnvironment = await provider.putFileFromPath(environmentFile, environmentKey);
  fs.rmSync(environmentFile, { force: true });
  const completion = await db.completeExpertRResultByWorker(jobId, 'sandbox-worker', claim.claimToken, {
    environmentArtifact: { artifactType: 'expert_r_environment', storageKind: 'local_internal', internalStorageKey: environmentKey,
      checksumSha256: storedEnvironment.checksumSha256, sizeBytes: storedEnvironment.sizeBytes, metadata: { environment } },
    result: { objectType: 'generic', displayName: 'Expert R result', metadata: { analysisKind: 'expert_r', ...provenance,
      outputBundleChecksumSha256: stored.checksumSha256, nFiles: listed.length } },
    bundleArtifact: {
      artifactType: 'expert_r_bundle', storageKind: 'local_internal', internalStorageKey: key,
      checksumSha256: stored.checksumSha256, sizeBytes: stored.sizeBytes,
      metadata: { ...provenance, nFiles: listed.length, outputBytes: listed.reduce((n, f) => n + f.sizeBytes, 0), files: listed },
    },
    summaryArtifact: { artifactType: 'expert_r_summary', storageKind: 'metadata_only', metadata: { ...provenance, files: listed,
      nFiles: listed.length, outputBundleChecksumSha256: stored.checksumSha256, outputBundleSizeBytes: stored.sizeBytes, downloadable: false } },
  });
  await db.completeJobByWorker(jobId, 'sandbox-worker', claim.claimToken, { resultAnalysisObjectId: completion.resultObject.id });
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(archive, { force: true });
  return completion;
}

async function jobIdOf(runId) {
  return (await db.query('SELECT job_id FROM agent_sandbox_runs WHERE id = $1', [runId])).rows[0].job_id;
}

describe.skipIf(!CONFIGURED)('agent sandboxes', () => {
  it('keeps agent R on the server when the sponsor runner is not Linux, and sends it to a Linux runner', async () => {
    const ctx = await setup();
    const addRunner = async (platform) => {
      const id = `runner_${crypto.randomBytes(12).toString('hex')}`;
      await db.query(`INSERT INTO compute_runners (id, owner_user_id, name, token_hash, r_api_token, platform)
        VALUES ($1, $2, 'laptop', $3, 'x', $4)`, [id, ctx.sponsor.user.id, crypto.randomBytes(16).toString('hex'), platform]);
      await db.query('UPDATE users SET default_runner_id = $1 WHERE id = $2', [id, ctx.sponsor.user.id]);
      return id;
    };
    await addRunner('win32-x64');
    const windows = await submit(ctx, 'req-sandbox-w001');
    expect(windows.status, JSON.stringify(windows.data)).toBe(201);
    const onServer = (await db.query('SELECT runner_id, parameters_json FROM jobs WHERE id = $1', [await jobIdOf(windows.data.run.id)])).rows[0];
    expect(onServer.runner_id).toBeNull();
    expect(JSON.parse(onServer.parameters_json).environment).toBeTruthy();
    await db.query("UPDATE jobs SET status = 'canceled' WHERE id = $1", [await jobIdOf(windows.data.run.id)]);

    const linux = await addRunner('linux-x64');
    const second = await submit(ctx, 'req-sandbox-w002');
    expect(second.status, JSON.stringify(second.data)).toBe(201);
    const onRunner = (await db.query('SELECT runner_id, parameters_json FROM jobs WHERE id = $1', [await jobIdOf(second.data.run.id)])).rows[0];
    expect(onRunner.runner_id).toBe(linux);
    expect(JSON.parse(onRunner.parameters_json).environment).toBeUndefined();
    await db.query('UPDATE users SET default_runner_id = NULL WHERE id = $1', [ctx.sponsor.user.id]);
  });

  it('refuses the server sandbox policy for a job that ran on a compute runner', async () => {
    const ctx = await setup();
    const first = await submit(ctx, 'req-sandbox-r001');
    expect(first.status, JSON.stringify(first.data)).toBe(201);
    const jobId = await jobIdOf(first.data.run.id);
    const runnerId = `runner_${crypto.randomBytes(12).toString('hex')}`;
    await db.query(`INSERT INTO compute_runners (id, owner_user_id, name, token_hash, r_api_token)
      VALUES ($1, $2, 'test runner', $3, 'x')`, [runnerId, ctx.sponsor.user.id, crypto.randomBytes(16).toString('hex')]);
    const onRunner = async () => { await db.query('UPDATE jobs SET runner_id = $1 WHERE id = $2', [runnerId, jobId]); };
    await expect(completeSandboxJob(ctx, jobId, { 'a.csv': 'x\n1\n' }, { onClaim: onRunner })).rejects.toMatchObject({ code: 'INVALID_EXPERT_R_RESULT' });
  });

  it('records the runner-confined policy for runner jobs', async () => {
    const ctx = await setup();
    const first = await submit(ctx, 'req-sandbox-r002');
    const jobId = await jobIdOf(first.data.run.id);
    const runnerId = `runner_${crypto.randomBytes(12).toString('hex')}`;
    await db.query(`INSERT INTO compute_runners (id, owner_user_id, name, token_hash, r_api_token)
      VALUES ($1, $2, 'test runner', $3, 'x')`, [runnerId, ctx.sponsor.user.id, crypto.randomBytes(16).toString('hex')]);
    const onRunner = async () => { await db.query('UPDATE jobs SET runner_id = $1 WHERE id = $2', [runnerId, jobId]); };
    const completion = await completeSandboxJob(ctx, jobId, { 'a.csv': 'x\n1\n' }, { policy: 'runner-confined-r.v1', onClaim: onRunner });
    expect(completion.resultObject.id).toMatch(/^ao_/);
  });

  it('runs an agent script on a read-only pinned input and keeps the output as a draft until promoted', async () => {
    const ctx = await setup();
    const listed = await ctx.agent('/sandboxes');
    expect(listed.status).toBe(200);
    expect(listed.data.sandboxes[0]).toMatchObject({ id: ctx.sandbox.id, runtime: { network: 'none' } });

    // Own R needs a reason naming the verified code that was checked.
    const noReason = await submit(ctx, 'req-sandbox-0000', { reason: undefined });
    expect(noReason.status).toBe(400);
    expect(noReason.data.code).toBe('REASON_REQUIRED');
    expect((await submit(ctx, 'req-sandbox-000a', { reason: 'too short' })).data.code).toBe('REASON_REQUIRED');
    // ...and the analysis tab it serves, for the agent notebook.
    expect((await submit(ctx, 'req-sandbox-000b', { tab: undefined })).data.code).toBe('TAB_REQUIRED');
    expect((await submit(ctx, 'req-sandbox-000c', { tab: 'markers' })).data.code).toBe('TAB_REQUIRED');

    const first = await submit(ctx);
    expect(first.status, JSON.stringify(first.data)).toBe(201);
    expect(first.data.run).toMatchObject({ authorship: 'ai_written', reason: REASON, tab: 'cluster' });
    expect(first.data.run).toMatchObject({ state: 'queued', runNumber: 1, inputAnalysisObjectId: ctx.object.id });
    expect(first.data.run.steps.map((s) => s.title)).toEqual(['Load', 'Cluster']);
    expect(first.data.run.steps[1].readable).toBe(
      'obj <- FindClusters(obj, resolution = 0.5)\nwrite_table(data.frame(cluster = 1:2), "clusters.csv")\nsave_figure(DimPlot(obj), "umap.png")');
    const replay = await submit(ctx);
    expect(replay.status).toBe(200);
    expect(replay.data).toMatchObject({ replayed: true, run: { id: first.data.run.id } });
    const conflict = await submit(ctx, 'req-sandbox-0001', { title: 'Something else' });
    expect(conflict.data.code).toBe('IDEMPOTENCY_CONFLICT');

    // The job is an ordinary one-shot Expert R job owned by the sponsor, with the
    // environment pinned and the script retained as source.
    const jobId = await jobIdOf(first.data.run.id);
    const job = (await db.query('SELECT * FROM jobs WHERE id = $1', [jobId])).rows[0];
    expect(job).toMatchObject({ job_type: 'expert.r.v1', analysis_object_id: ctx.object.id, max_attempts: 1 });
    expect(Number(job.owner_user_id)).toBe(Number(ctx.sponsor.user.id));
    expect(JSON.parse(job.parameters_json).environment).toBeTruthy();

    const completion = await completeSandboxJob(ctx, jobId, { 'clusters.csv': 'cluster\n1\n2\n', 'umap.png': PNG });
    const run = await ctx.agent(`/sandbox-runs/${first.data.run.id}`);
    expect(run.data.run).toMatchObject({ state: 'draft_ready', review: { state: 'draft' }, resultAnalysisObjectId: completion.resultObject.id });
    expect(run.data.run.files.map((f) => [f.name, f.kind])).toEqual([['clusters.csv', 'text'], ['umap.png', 'image']]);
    // The saved result is named after the run, not a generic label.
    expect(completion.resultObject.displayName ?? (await db.query('SELECT display_name FROM analysis_objects WHERE id = $1',
      [completion.resultObject.id])).rows[0].display_name).toBe(`Agent run 1: ${run.data.run.title}`);

    // The result object itself carries the AI-written flag and its review state.
    const flagged = await api(server, `${ctx.base}/analysis-objects/${completion.resultObject.id}`, { token: ctx.sponsor.token });
    expect(flagged.data.aiAuthorship).toMatchObject({
      kind: 'ai_written_code', sandboxRunId: first.data.run.id, reviewState: 'draft', reason: REASON,
    });
    const plain = await api(server, `${ctx.base}/analysis-objects/${ctx.object.id}`, { token: ctx.sponsor.token });
    expect(plain.data.aiAuthorship).toBeUndefined();

    const table = await ctx.agent(`/sandbox-runs/${first.data.run.id}/files/clusters.csv`);
    expect(table.data).toMatchObject({ kind: 'text', text: 'cluster\n1\n2\n' });
    const image = await ctx.agent(`/sandbox-runs/${first.data.run.id}/files/umap.png`);
    expect(Buffer.from(image.data.base64, 'base64').equals(PNG)).toBe(true);
    expect((await ctx.agent(`/sandbox-runs/${first.data.run.id}/files/missing.csv`)).status).toBe(404);
    expect((await ctx.agent(`/sandbox-runs/${first.data.run.id}/files/..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);

    // The input object is unchanged and the draft is not visible to a collaborator.
    const collaborator = await createUserWithToken({ email: 'collab@example.com' });
    await db.addProjectMemberByEmail(ctx.project.id, collaborator.user.email, 'analyst', { userId: ctx.sponsor.user.id });
    expect(await db.getProjectAnalysisObject(collaborator.user.id, ctx.project.id, completion.resultObject.id)).toBeNull();
    expect((await api(server, `${ctx.base}/agent-sandboxes/${ctx.sandbox.id}`, { token: collaborator.token })).status).toBe(404);

    // The sponsor reviews: sees the file and promotes.
    const raw = await api(server, `${ctx.base}/agent-sandbox-runs/${first.data.run.id}/files/umap.png`, { token: ctx.sponsor.token });
    expect(raw.status).toBe(200);
    expect(raw.res.headers.get('content-type')).toBe('image/png');
    const review = await api(server, `${ctx.base}/agent-sandbox-runs/${first.data.run.id}/review`, {
      method: 'POST', token: ctx.sponsor.token, body: { decision: 'promoted', note: 'Clusters look right.' },
    });
    expect(review.status, JSON.stringify(review.data)).toBe(200);
    expect(review.data.run.review).toMatchObject({ state: 'promoted', branchId: expect.stringMatching(/^br_/) });
    const projectObjects = await api(server, `${ctx.base}/analysis-objects`, { token: collaborator.token });
    expect(projectObjects.data.find((o) => o.id === completion.resultObject.id).aiAuthorship).toMatchObject({ reviewState: 'promoted' });
    expect(await db.getProjectAnalysisObject(collaborator.user.id, ctx.project.id, completion.resultObject.id)).toBeTruthy();
    const again = await api(server, `${ctx.base}/agent-sandbox-runs/${first.data.run.id}/review`, {
      method: 'POST', token: ctx.sponsor.token, body: { decision: 'discarded' },
    });
    expect(again.data.code).toBe('ALREADY_REVIEWED');

    const audit = await db.query('SELECT action, actor_kind FROM automation_audit_events ORDER BY created_at, id');
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['sandbox.created', 'sandbox-run.admitted', 'sandbox-run.promoted']));
  });

  it('stages stored outputs of earlier runs read-only and pages large text files', async () => {
    const ctx = await setup();
    const refused = await submit(ctx, 'req-sandbox-0a00', { script: "write.csv(iris, '/etc/out.csv')\nsystem('ls')" });
    expect(refused.status).toBe(400);
    expect(refused.data).toMatchObject({ code: 'SCRIPT_CHECK_FAILED', details: { errors: [{ line: 1 }, { line: 2 }] } });
    const { checkpointArtifactId } = await db.resolveCheckpointArtifact(ctx.object.id, ctx.project.id);
    expect((await submit(ctx, 'req-sandbox-0a01', { inputArtifacts: ['nope'] })).status).toBe(400);
    const missing = await submit(ctx, 'req-sandbox-0a02', { inputArtifacts: [`art_${'0'.repeat(24)}`] });
    expect(missing.data.code).toBe('INPUT_NOT_FOUND');
    const first = await submit(ctx, 'req-sandbox-0a03', { inputArtifacts: [checkpointArtifactId] });
    expect(first.status, JSON.stringify(first.data)).toBe(201);
    const jobId = await jobIdOf(first.data.run.id);
    const job = (await db.query('SELECT parameters_json FROM jobs WHERE id = $1', [jobId])).rows[0];
    expect(JSON.parse(job.parameters_json).artifactInputs).toEqual([checkpointArtifactId]);

    const lines = Array.from({ length: 30000 }, (_, i) => `gene${i},${i}`).join('\n');
    const big = `gene,value\n${lines}\n`;
    await completeSandboxJob(ctx, jobId, { 'all.csv': big }, {
      onClaim: async (claim) => {
        const staged = await db.getExpertRPrivateInputsForJobByWorker(jobId, 'sandbox-worker', claim.claimToken);
        expect(staged).toEqual([expect.objectContaining({ id: checkpointArtifactId, originalFilename: 'checkpoint.rds',
          checksumSha256: 'c'.repeat(64), sizeBytes: 2048, internalStorageKey: expect.stringContaining('/checkpoints/') })]);
      },
    });
    let offset = 0;
    let text = '';
    let pages = 0;
    for (;;) {
      const page = await ctx.agent(`/sandbox-runs/${first.data.run.id}/files/all.csv${offset ? `?offset=${offset}` : ''}`);
      expect(page.status, JSON.stringify(page.data)).toBe(200);
      expect(page.data.sizeBytes).toBe(Buffer.byteLength(big));
      expect(page.data.text.endsWith('\n')).toBe(true);
      text += page.data.text;
      pages += 1;
      if (page.data.nextOffset === null) break;
      offset = page.data.nextOffset;
    }
    expect(pages).toBeGreaterThan(1);
    expect(text).toBe(big);
    expect((await ctx.agent(`/sandbox-runs/${first.data.run.id}/files/all.csv?offset=99999999`)).status).toBe(400);

    // A later run builds on an output file of this one.
    const fromRun = { runId: first.data.run.id, file: 'all.csv' };
    expect((await submit(ctx, 'req-sandbox-0a04', { inputFiles: [{ runId: first.data.run.id, file: 'nope.csv' }] })).data.code)
      .toBe('INPUT_NOT_FOUND');
    const chained = await submit(ctx, 'req-sandbox-0a05', { inputFiles: [fromRun] });
    expect(chained.status, JSON.stringify(chained.data)).toBe(201);
    const chainedJob = (await db.query('SELECT parameters_json FROM jobs WHERE id = $1', [await jobIdOf(chained.data.run.id)])).rows[0];
    const [fileArtifact] = JSON.parse(chainedJob.parameters_json).artifactInputs;
    expect(fileArtifact).toMatch(/^art_[0-9a-f]{24}$/);
    const resolved = await db.resolveExpertRArtifactInput(fileArtifact, ctx.project.id);
    expect(resolved).toMatchObject({ originalFilename: 'all.csv', sizeBytes: Buffer.byteLength(big),
      checksumSha256: crypto.createHash('sha256').update(big).digest('hex') });
    // The copy is made once and reused, even when a later submission is refused.
    expect((await submit(ctx, 'req-sandbox-0a06', { inputFiles: [fromRun] })).data.code).toBe('BUDGET_EXCEEDED');
    const copies = await db.query(`SELECT id FROM job_artifacts WHERE job_id = $1 AND artifact_type = 'sandbox_output_file'`, [jobId]);
    expect(copies.rows.map((row) => row.id)).toEqual([fileArtifact]);
  });

  it('answers read-only aggregate queries about a saved analysis', async () => {
    const ctx = await setup();
    const delegation = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token,
      body: { agentName: 'Reader', capabilities: [...CAPS, 'results.inspect'], disclosureProfile: 'labels' },
    });
    expect(delegation.status, JSON.stringify(delegation.data)).toBe(201);
    const reader = (p, options = {}) => api(server, `/api/automation/v1/projects/${ctx.project.id}${p}`, {
      ...options, headers: { Authorization: `Bearer ${delegation.data.credential.token}`, ...(options.headers || {}) },
    });
    const ask = (body) => reader(`/analysis-objects/${ctx.object.id}/query`, { method: 'POST', body });

    // The first agent has no labels disclosure or inspect capability.
    expect((await ctx.agent(`/analysis-objects/${ctx.object.id}/query`, { method: 'POST', body: {} })).status).toBe(403);
    expect((await ask({ recipe: 'study_de' })).data.code).toBe('INVALID_INPUT');
    expect((await ask({ recipe: 'overview', splitBy: 'sample' })).data.code).toBe('INVALID_INPUT');
    expect((await ask({ recipe: 'feature_by_group' })).data.code).toBe('INVALID_INPUT');
    expect((await reader('/analysis-objects/obj_missing/query', { method: 'POST', body: {} })).status).toBe(404);

    const asked = await ask({ recipe: 'feature_by_group', features: ['ISG15'], groupBy: 'cell_type', splitBy: 'sample', waitSeconds: 0 });
    expect(asked.status, JSON.stringify(asked.data)).toBe(200);
    expect(asked.data).toMatchObject({ state: 'queued', queryId: expect.stringMatching(/^aq_/),
      parameters: { recipe: 'feature_by_group', features: ['ISG15'], groupBy: 'cell_type', splitBy: 'sample' } });

    // The worker runs the job as the sponsor and records the aggregate summary.
    const claim = await db.claimNextJob('query-worker', { allowedJobTypes: ['explore.summarize.v1'], leaseSeconds: 30 });
    expect(claim.analysisObjectId).toBe(ctx.object.id);
    expect(Number(claim.ownerUserId)).toBe(Number(ctx.sponsor.user.id));
    const summary = { recipe: 'feature_by_group', nCells: 10, panels: [{ type: 'feature_group', title: 'ISG15 by group and sample', field: 'sample',
      rows: [{ feature: 'ISG15', group: 'T', split: 'd1', average: 1.5, pctDetected: 40, count: 5 }] }] };
    await db.createJobArtifactByWorker(claim.id, 'query-worker', claim.claimToken, {
      artifactType: 'exploration_summary', name: 'Exploration', storageKind: 'metadata_only', metadata: { summary },
    });
    await db.completeJobByWorker(claim.id, 'query-worker', claim.claimToken);
    const answer = await reader(`/queries/${asked.data.queryId}`);
    expect(answer.data).toMatchObject({ state: 'completed', result: summary });
    expect((await ctx.agent(`/queries/${asked.data.queryId}`)).status).toBe(403);
    const audit = await db.query("SELECT target_id FROM automation_audit_events WHERE action = 'analysis.queried'");
    expect(audit.rows.map((r) => r.target_id)).toEqual([ctx.object.id]);
  });

  it('lists verified code for the agent before it writes its own', async () => {
    const ctx = await setup();
    const verified = await ctx.agent('/verified-code');
    expect(verified.status, JSON.stringify(verified.data)).toBe(200);
    expect(verified.data.schema).toBe('cairn.automation.verified-code.v1');
    expect(verified.data.guidance).toMatch(/Use verified code first/);
    const keys = verified.data.entries.map((e) => e.key);
    expect(keys).toEqual(expect.arrayContaining(['seurat-qc-cluster', 'seurat-markers', 'doublets-scdblfinder', 'pseudobulk-de']));
    const doublets = verified.data.entries.find((e) => e.key === 'doublets-scdblfinder');
    expect(doublets).toMatchObject({ kind: 'trusted-method', approvedForProject: false, upstream: { url: expect.stringMatching(/^https:/) } });
    expect(doublets.parameters.find((p) => p.key === 'sample-column')).toMatchObject({ role: 'design' });
    expect(verified.data.entries.find((e) => e.key === 'seurat-qc-cluster').kind).toBe('built-in-workflow');
    expect(verified.data.workflows.length).toBeGreaterThan(0);
    expect(JSON.stringify(verified.data)).not.toMatch(/handlerFiles|r-backend[\\/]/);
  });

  it('enforces capability, sandbox budgets, and input pinning', async () => {
    const ctx = await setup({ sandbox: { maxRuns: 1 } });
    const other = await submit(ctx, 'req-sandbox-0002', { inputAnalysisObjectId: 'obj_not_in_sandbox' });
    expect(other.data.code).toBe('STUDY_AMENDMENT_REQUIRED');
    expect((await submit(ctx)).status).toBe(201);
    const over = await submit(ctx, 'req-sandbox-0003', { title: 'Second' });
    expect(over.status).toBe(429);
    expect(over.data.details.budget).toBe('sandbox-runs');

    const busy = await setup2(ctx, { maxOutstandingRuns: 1 });
    expect((await busy.submit('req-sandbox-0006')).status).toBe(201);
    expect((await busy.submit('req-sandbox-0007')).data.details.budget).toBe('sponsor');

    const readOnly = await setupSecondAgent(ctx, ['metadata.read', 'results.read']);
    expect((await readOnly(`/sandboxes`)).status).toBe(403);
    expect((await readOnly(`/sandboxes/${ctx.sandbox.id}/runs`, {
      method: 'POST', body: { requestId: 'req-sandbox-0005', title: 'x', script: 'print(1)' },
    })).data.code).toBe('SCOPE_DENIED');
  });

  it('cancels a queued run before any R contact when the delegation is revoked or the sandbox closes', async () => {
    const ctx = await setup();
    const run = (await submit(ctx)).data.run;
    await api(server, `${ctx.base}/agent-sandboxes/${ctx.sandbox.id}/close`, { method: 'POST', token: ctx.sponsor.token });
    expect(await db.claimNextJob('w', { allowedJobTypes: ['expert.r.v1'], leaseSeconds: 30 })).toBeNull();
    const job = (await db.query('SELECT status FROM jobs WHERE id = $1', [await jobIdOf(run.id)])).rows[0];
    expect(job.status).toBe('canceled');
    expect((await submit(ctx, 'req-sandbox-0009', { title: 'After close' })).data.code).toBe('SANDBOX_CLOSED');
  });

  it('refuses a sandbox whose input has no saved version, or that the person does not own', async () => {
    const ctx = await setup();
    const bare = await db.createProjectAnalysisObject(ctx.sponsor.user.id, ctx.project.id, { objectType: 'seurat', displayName: 'Unsaved' });
    const refused = await api(server, `${ctx.base}/agent-sandboxes`, {
      method: 'POST', token: ctx.sponsor.token, body: { name: 'x', analysisObjectIds: [bare.id] },
    });
    expect(refused.data.code).toBe('INPUT_NOT_APPLICABLE');
    const collaborator = await createUserWithToken({ email: 'collab2@example.com' });
    await db.addProjectMemberByEmail(ctx.project.id, collaborator.user.email, 'analyst', { userId: ctx.sponsor.user.id });
    const notMine = await api(server, `${ctx.base}/agent-sandboxes`, {
      method: 'POST', token: collaborator.token, body: { name: 'x', analysisObjectIds: [ctx.object.id] },
    });
    expect(notMine.status).toBe(404);
  });

  // A second sandbox with room for runs and a second agent with its own limits.
  async function setup2(ctx, limits) {
    const sandbox = await api(server, `${ctx.base}/agent-sandboxes`, {
      method: 'POST', token: ctx.sponsor.token, body: { name: 'Second', analysisObjectIds: [ctx.object.id], maxRuns: 5, maxOutstandingRuns: 5 },
    });
    const delegation = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token, body: { agentName: 'Busy', capabilities: CAPS, limits },
    });
    const token = delegation.data.credential.token;
    return {
      submit: (requestId) => api(server, `/api/automation/v1/projects/${ctx.project.id}/sandboxes/${sandbox.data.sandbox.id}/runs`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: { requestId, title: requestId, script: SCRIPT, reason: REASON, tab: 'cluster' },
      }),
    };
  }

  async function setupSecondAgent(ctx, caps) {
    const delegation = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token, body: { agentName: 'Reader', capabilities: caps },
    });
    const token = delegation.data.credential.token;
    return (p, options = {}) => api(server, `/api/automation/v1/projects/${ctx.project.id}${p}`, {
      ...options, headers: { Authorization: `Bearer ${token}` },
    });
  }
});

describe.skipIf(!CONFIGURED)('agent notebook', () => {
  it('streams project refresh signals for committed notes and sandbox job changes', async () => {
    const ctx = await setup();
    const outsider = await createUserWithToken({ email: 'outsider@example.com' });
    const path = `${ctx.base}/agent-notebook/events`;
    expect((await api(server, path, { token: outsider.token })).status).toBe(404);
    const controller = new AbortController();
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        headers: { Cookie: `${config.sessionCookieName()}=${encodeURIComponent(ctx.sponsor.token)}` },
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = '';
      async function readChange() {
        for (;;) {
          const end = buffered.indexOf('\n\n');
          if (end !== -1) {
            const frame = buffered.slice(0, end);
            buffered = buffered.slice(end + 2);
            if (frame.startsWith('event:')) return frame;
          } else {
            const { value, done } = await reader.read();
            if (done) throw new Error('Event stream ended before a change arrived.');
            buffered += value;
          }
        }
      }
      const signal = 'event: notebook-changed\ndata: {}';
      expect(await readChange()).toBe(signal);
      expect((await ctx.agent('/notebook/notes', {
        method: 'POST', body: { requestId: 'note-live-01', tab: 'cluster', markdown: 'Inspect the markers.' },
      })).status).toBe(201);
      expect(await readChange()).toBe(signal);
      const run = await submit(ctx);
      expect(run.status, JSON.stringify(run.data)).toBe(201);
      expect(await readChange()).toBe(signal);
      await completeSandboxJob(ctx, await jobIdOf(run.data.run.id), { 'clusters.csv': 'cluster\n1\n' }, {
        onClaim: async () => { expect(await readChange()).toBe(signal); },
      });
      expect(await readChange()).toBe(signal);
    } finally {
      controller.abort();
    }
  }, 10000);

  it('files agent scripts and notes under analysis tabs, oldest first, for people who may review them', async () => {
    const ctx = await setup();
    const note = (requestId, tab, markdown) => ctx.agent('/notebook/notes', { method: 'POST', body: { requestId, tab, markdown } });

    const intro = await note('note-0000001', 'cluster', 'Next I re-cluster at resolution 0.5 to split the T cells.');
    expect(intro.status, JSON.stringify(intro.data)).toBe(201);
    expect(intro.data.note).toMatchObject({ kind: 'note', tab: 'cluster', authorship: 'ai_written',
      agent: { displayName: 'Analyst agent' } });
    expect((await note('note-0000001', 'cluster', 'Next I re-cluster at resolution 0.5 to split the T cells.')).data)
      .toMatchObject({ replayed: true, note: { id: intro.data.note.id } });
    expect((await note('note-0000001', 'cluster', 'Different text')).data.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await note('note-0000002', 'nowhere', 'x')).data.code).toBe('TAB_REQUIRED');
    expect((await note('note-0000003', 'deg', '')).status).toBe(400);
    expect((await note('note-0000004', 'deg', 'x'.repeat(8001))).status).toBe(400);

    const run = await submit(ctx);
    expect(run.status, JSON.stringify(run.data)).toBe(201);
    await completeSandboxJob(ctx, await jobIdOf(run.data.run.id), { 'clusters.csv': 'cluster\n1\n2\n', 'umap.png': PNG });
    const outro = await note('note-0000005', 'deg', 'Cluster 3 looks like NK cells; markers next.');
    expect(outro.status).toBe(201);

    const book = await api(server, `${ctx.base}/agent-notebook`, { token: ctx.sponsor.token });
    expect(book.status, JSON.stringify(book.data)).toBe(200);
    expect(book.data.schema).toBe('cairn.agent-notebook.v1');
    expect(book.data.cells.map((c) => [c.kind, c.tab])).toEqual([['note', 'cluster'], ['agent_code', 'cluster'], ['note', 'deg']]);
    expect(book.data.cells[1]).toMatchObject({
      id: run.data.run.id, authorship: 'ai_written', tabAssigned: true, reason: REASON, state: 'draft_ready',
      review: { state: 'draft' }, inputAnalysisObjectId: ctx.object.id, title: 'Cluster and plot',
    });
    expect(book.data.cells[1].steps.map((s) => s.title)).toEqual(['Load', 'Cluster']);
    expect(book.data.cells[1].files.map((f) => f.name)).toEqual(['clusters.csv', 'umap.png']);
    expect(book.data.tabs.find((t) => t.id === 'cluster')).toMatchObject({ label: 'Clustering & annotation', cellCount: 2 });
    expect(book.data.hiddenSandboxRuns).toBe(0);

    const onlyDeg = await api(server, `${ctx.base}/agent-notebook?tab=deg`, { token: ctx.sponsor.token });
    expect(onlyDeg.data.cells.map((c) => c.id)).toEqual([outro.data.note.id]);
    expect((await api(server, `${ctx.base}/agent-notebook?tab=bogus`, { token: ctx.sponsor.token })).status).toBe(400);

    // The agent reads back its own cells.
    const own = await ctx.agent('/notebook');
    expect(own.status, JSON.stringify(own.data)).toBe(200);
    expect(own.data.cells.map((c) => c.kind)).toEqual(['note', 'agent_code', 'note']);

    // A viewer who may not review the sponsor's sandbox sees the notes, and a
    // count of the runs held back, but not the scripts.
    const viewer = await createUserWithToken({ email: 'viewer@example.com', displayName: 'Viewer' });
    await db.addProjectMember(ctx.project.id, viewer.user.id, 'viewer');
    const viewed = await api(server, `${ctx.base}/agent-notebook`, { token: viewer.token });
    expect(viewed.status).toBe(200);
    expect(viewed.data.cells.map((c) => c.kind)).toEqual(['note', 'note']);
    expect(viewed.data.hiddenSandboxRuns).toBe(1);

    const outsider = await createUserWithToken({ email: 'outsider@example.com', displayName: 'Outsider' });
    expect((await api(server, `${ctx.base}/agent-notebook`, { token: outsider.token })).status).toBe(404);
  });

  it('keeps notebook notes append-only and needs report.write to add one', async () => {
    const ctx = await setup({ caps: ['metadata.read', 'results.read', 'development.executeCandidate'] });
    const denied = await ctx.agent('/notebook/notes', { method: 'POST', body: { requestId: 'note-0000001', tab: 'qc', markdown: 'x' } });
    expect(denied.status).toBe(403);
    await db.query(
      `INSERT INTO agent_notebook_notes (id, project_id, delegation_id, agent_principal_id, sponsor_user_id, request_id,
         request_sha256, analysis_tab, body_markdown)
       SELECT 'nbn_' || repeat('a', 24), $1, d.id, d.agent_principal_id, $2, 'note-0000009', repeat('b', 64), 'qc', 'Kept'
         FROM agent_delegations d WHERE d.id = $3`,
      [ctx.project.id, ctx.sponsor.user.id, ctx.delegation.id]);
    await expect(db.query("UPDATE agent_notebook_notes SET body_markdown = 'changed'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.query('DELETE FROM agent_notebook_notes')).rejects.toMatchObject({ code: '55000' });
  });
});

describe.skipIf(!CONFIGURED)('agent reports', () => {
  it('drafts sections with sandbox figures, takes review feedback, and finalizes only when every section is approved', async () => {
    const ctx = await setup();
    const run = (await submit(ctx)).data.run;
    await completeSandboxJob(ctx, await jobIdOf(run.id), { 'umap.png': PNG, 'clusters.csv': 'cluster\n1\n' });

    const report = await ctx.agent('/reports', { method: 'POST', body: { requestId: 'req-report-0001', title: 'PBMC clustering' } });
    expect(report.status, JSON.stringify(report.data)).toBe(201);
    const reportId = report.data.report.id;
    const write = (requestId, body) => ctx.agent(`/reports/${reportId}/sections`, { method: 'POST', body: { requestId, ...body } });
    const methods = await write('req-section-0001', { key: 'methods', heading: 'Methods', body: 'Clustered with Seurat.' });
    expect(methods.status, JSON.stringify(methods.data)).toBe(201);
    const results = await write('req-section-0002', {
      key: 'results', heading: 'Results', body: 'Two clusters.',
      figures: [{ sandboxRunId: run.id, file: 'umap.png', caption: 'UMAP of clusters' }],
    });
    expect(results.data.section).toMatchObject({ position: 1, version: 1, status: 'awaiting_review',
      figures: [{ sandboxRunId: run.id, file: 'umap.png', scriptSha256: run.scriptSha256 }] });
    const badFigure = await write('req-section-0003', { key: 'extra', heading: 'Extra', body: 'x',
      figures: [{ sandboxRunId: run.id, file: 'nope.png' }] });
    expect(badFigure.status).toBe(404);

    const reviewUrl = `${ctx.base}/agent-reports/${reportId}/reviews`;
    await api(server, reviewUrl, { method: 'POST', token: ctx.sponsor.token,
      body: { sectionId: methods.data.section.id, decision: 'approved' } });
    const change = await api(server, reviewUrl, { method: 'POST', token: ctx.sponsor.token,
      body: { sectionId: results.data.section.id, decision: 'changes_requested', comment: 'Report cluster sizes.' } });
    expect(change.status).toBe(201);
    const blocked = await api(server, `${ctx.base}/agent-reports/${reportId}/finalize`, { method: 'POST', token: ctx.sponsor.token, body: {} });
    expect(blocked.data).toMatchObject({ code: 'REVIEW_INCOMPLETE', details: { sections: ['results'] } });

    // The agent sees the feedback and revises; the new version needs its own review.
    const seen = await ctx.agent(`/reports/${reportId}`);
    const resultsSection = seen.data.report.sections.find((s) => s.key === 'results');
    expect(resultsSection.reviews[0]).toMatchObject({ decision: 'changes_requested', comment: 'Report cluster sizes.' });
    const revised = await write('req-section-0004', { key: 'results', heading: 'Results', body: 'Two clusters of 10 and 12 cells.',
      figures: [{ sandboxRunId: run.id, file: 'umap.png', caption: 'UMAP of clusters' }] });
    expect(revised.data.section).toMatchObject({ version: 2, position: 1, status: 'awaiting_review' });
    await api(server, reviewUrl, { method: 'POST', token: ctx.sponsor.token, body: { sectionId: revised.data.section.id, decision: 'approved' } });
    const finalized = await api(server, `${ctx.base}/agent-reports/${reportId}/finalize`, { method: 'POST', token: ctx.sponsor.token, body: {} });
    expect(finalized.status, JSON.stringify(finalized.data)).toBe(200);
    expect(finalized.data.report.status).toBe('finalized');
    expect((await write('req-section-0005', { key: 'discussion', heading: 'Discussion', body: 'x' })).data.code).toBe('REPORT_FINALIZED');

    const exported = await api(server, `${ctx.base}/agent-reports/${reportId}/export`, { token: ctx.sponsor.token });
    const markdown = exported.data;
    expect(markdown).toContain('# PBMC clustering');
    expect(markdown).toContain('## Results\n\nTwo clusters of 10 and 12 cells.');
    expect(markdown).toContain(`![UMAP of clusters](figures/${run.id}/umap.png)`);
    expect(markdown.indexOf('## Methods')).toBeLessThan(markdown.indexOf('## Results'));
  });

  it('keeps report history append-only in the database', async () => {
    const ctx = await setup();
    const report = await ctx.agent('/reports', { method: 'POST', body: { requestId: 'req-report-0002', title: 'T' } });
    await ctx.agent(`/reports/${report.data.report.id}/sections`, { method: 'POST',
      body: { requestId: 'req-section-0010', key: 'intro', heading: 'Intro', body: 'Hello' } });
    await expect(db.query("UPDATE agent_report_sections SET body_markdown = 'changed'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.query('DELETE FROM agent_reports')).rejects.toMatchObject({ code: '55000' });
  });
});

describe.skipIf(!CONFIGURED)('analysis ledger', () => {
  const { CHECKLIST_KEYS } = require('../shared/analysisLedger.mjs');

  async function withRun(ctx) {
    const run = (await submit(ctx)).data.run;
    await completeSandboxJob(ctx, await jobIdOf(run.id), { 'umap.png': PNG, 'clusters.csv': 'cluster,n\n1,10\n2,12\n' });
    return run;
  }
  const record = (ctx, requestId, entry) => ctx.agent('/ledger', { method: 'POST', body: { requestId, ...entry } });

  it('records entries citing verified run outputs, rejects evidence it cannot find, and replays by requestId', async () => {
    const ctx = await setup();
    const run = await withRun(ctx);
    expect((await ctx.agent('/ledger/audit')).data.uncitedRuns).toEqual([{ id: run.id, title: 'Cluster and plot' }]);
    const finding = {
      kind: 'finding', tab: 'cluster', title: 'Two clusters', statement: 'The sample has two clusters of 10 and 12 cells.',
      confidence: 'high', sampleSupport: 'all',
      evidence: [{ sandboxRunId: run.id, file: 'clusters.csv', locator: 'column n', value: '10, 12' }],
    };
    const written = await record(ctx, 'ledger-0000001', finding);
    expect(written.status, JSON.stringify(written.data)).toBe(201);
    expect(written.data.entry).toMatchObject({ id: expect.stringMatching(/^led_[0-9a-f]{24}$/), kind: 'finding',
      evidence: [{ sandboxRunId: run.id, file: 'clusters.csv', scriptSha256: run.scriptSha256, checksumSha256: expect.stringMatching(/^[0-9a-f]{64}$/) }] });
    const replay = await record(ctx, 'ledger-0000001', finding);
    expect(replay.status).toBe(200);
    expect(replay.data).toMatchObject({ replayed: true, entry: { id: written.data.entry.id } });
    expect((await record(ctx, 'ledger-0000001', { ...finding, title: 'Other' })).data.code).toBe('IDEMPOTENCY_CONFLICT');

    const missingFile = await record(ctx, 'ledger-0000002', { ...finding, evidence: [{ ...finding.evidence[0], file: 'nope.csv' }] });
    expect(missingFile.data.code).toBe('EVIDENCE_NOT_FOUND');
    const wrongValue = await record(ctx, 'ledger-0000008', { ...finding,
      evidence: [{ sandboxRunId: run.id, file: 'clusters.csv', locator: 'row cluster=2, column n', value: '15' }] });
    expect(wrongValue.status).toBe(409);
    expect(wrongValue.data).toMatchObject({ code: 'EVIDENCE_VALUE_MISMATCH', details: { found: '12' } });
    const rightValue = await record(ctx, 'ledger-0000009', { ...finding, title: 'Cluster 2 size',
      evidence: [{ sandboxRunId: run.id, file: 'clusters.csv', locator: 'row cluster=2, column n', value: '12' }] });
    expect(rightValue.data.entry.evidence[0].valueCheck).toBe('matched');
    const noRun = await record(ctx, 'ledger-0000003', { ...finding, evidence: [{ file: 'clusters.csv', value: '10' }] });
    expect(noRun.data.code).toBe('EVIDENCE_RUN_REQUIRED');
    const invalid = await record(ctx, 'ledger-0000004', { ...finding, evidence: [] });
    expect(invalid.status).toBe(400);
    expect(invalid.data.code).toBe('INVALID_LEDGER_ENTRY');

    const issue = await record(ctx, 'ledger-0000005', { kind: 'issue', tab: 'qc', title: 'Odd cluster', observation: 'Cluster 2 is all one sample.' });
    const stranger = await record(ctx, 'ledger-0000006', { kind: 'issue', tab: 'qc', title: 'x', observation: 'x', status: 'accepted',
      refersTo: `led_${'0'.repeat(24)}`, resolution: 'x' });
    expect(stranger.data.code).toBe('INVALID_LEDGER_ENTRY');
    const audit = await ctx.agent('/ledger/audit');
    expect(audit.data.gaps.filter((gap) => gap.code === 'ISSUE_OPEN')).toEqual([
      expect.objectContaining({ entryIds: [issue.data.entry.id] }),
    ]);
    const closed = await record(ctx, 'ledger-0000007', { kind: 'issue', tab: 'qc', title: 'Odd cluster explained',
      observation: 'Re-checked.', status: 'resolved', refersTo: issue.data.entry.id, resolution: 'Cluster 2 is sample-specific stress.',
      evidence: [{ sandboxRunId: run.id, file: 'clusters.csv' }] });
    expect(closed.status, JSON.stringify(closed.data)).toBe(201);
    expect((await ctx.agent('/ledger/audit')).data.gaps.some((gap) => gap.code === 'ISSUE_OPEN')).toBe(false);
    expect((await ctx.agent('/ledger?kind=issue')).data.entries).toHaveLength(2);

    // People see the ledger and its audit; rows are append-only.
    const human = await api(server, `${ctx.base}/agent-ledgers`, { token: ctx.sponsor.token });
    expect(human.data.ledgers).toEqual([expect.objectContaining({ delegationId: ctx.delegation.id, audit: expect.any(Object) })]);
    expect(human.data.ledgers[0].entries).toHaveLength(4);
    await expect(db.query("UPDATE agent_ledger_entries SET entry_kind = 'check'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.query('DELETE FROM agent_ledger_entries')).rejects.toMatchObject({ code: '55000' });
  });

  it('asks the agent to record what its finished runs showed before starting more', async () => {
    const ctx = await setup({ limits: { maxOutstandingRuns: 3 }, sandbox: { maxRuns: 5 } });
    const first = await withRun(ctx);
    // One finished run may wait for its entry.
    const second = (await submit(ctx, 'req-sandbox-0002')).data.run;
    await completeSandboxJob(ctx, await jobIdOf(second.id), { 'clusters.csv': 'cluster,n\n1,10\n' });
    const behind = await submit(ctx, 'req-sandbox-0003');
    expect(behind.status).toBe(409);
    expect(behind.data).toMatchObject({ code: 'LEDGER_BEHIND' });
    expect(behind.data.details.runs.map((run) => run.id)).toEqual([first.id, second.id]);
    // Any entry is not enough: the run needs an interpretation.
    await record(ctx, 'ledger-0000030', { kind: 'decision', tab: 'cluster', title: 'Resolution', choice: '0.5',
      alternatives: ['1.0'], rationale: 'Two stable clusters.', impact: 'low',
      evidence: [{ sandboxRunId: first.id, file: 'clusters.csv' }] });
    expect((await submit(ctx, 'req-sandbox-0003')).data.code).toBe('LEDGER_BEHIND');
    const interpreted = await record(ctx, 'ledger-0000031', { kind: 'interpretation', tab: 'cluster', title: 'Two populations',
      observation: 'Two clusters of 10 and 12 cells.', meaning: 'Two cell states in the input.',
      alternatives: ['A technical split by library size'], test: 'Compare nCount between the clusters.',
      nextStep: 'Find markers of each cluster.', confidence: 'medium', evidence: [{ sandboxRunId: first.id, file: 'clusters.csv' }] });
    expect(interpreted.status, JSON.stringify(interpreted.data)).toBe(201);
    expect((await submit(ctx, 'req-sandbox-0003')).status).toBe(201);
  });

  it('reads signals tables from run outputs and lists strong signals no entry interprets', async () => {
    const ctx = await setup();
    const run = (await submit(ctx)).data.run;
    await completeSandboxJob(ctx, await jobIdOf(run.id), {
      'clusters.csv': 'cluster,n\n1,10\n',
      'characterize_signals.csv': 'source,group,contrast,kind,name,score,padj\nx,1,group_vs_rest,pathway,HALLMARK_COAGULATION,1.9,0.001\n',
    });
    const before = (await ctx.agent('/ledger/audit')).data;
    expect(before.signalCoverage).toEqual({ total: 1, interpreted: 0 });
    expect(before.gaps.find((gap) => gap.code === 'SIGNAL_NOT_INTERPRETED').message).toContain('HALLMARK_COAGULATION (+1.9)');
    await record(ctx, 'ledger-0000040', { kind: 'interpretation', tab: 'explore', title: 'Clotting program in cluster 1',
      observation: 'Coagulation genes are enriched in cluster 1.', meaning: 'A pro-thrombotic monocyte state.',
      alternatives: ['Platelet doublets'], test: 'Check Ppbp/Pf4 co-expression.', nextStep: 'Score platelet genes per cell.',
      confidence: 'low', evidence: [{ sandboxRunId: run.id, file: 'characterize_signals.csv' }] });
    const after = (await ctx.agent('/ledger/audit')).data;
    expect(after.signalCoverage).toEqual({ total: 1, interpreted: 1 });
    expect(after.gaps.some((gap) => gap.code === 'RUN_NOT_INTERPRETED')).toBe(false);
  });

  it('needs report.write to record, and metadata.read to read', async () => {
    const ctx = await setup({ caps: ['metadata.read', 'results.read', 'development.executeCandidate'] });
    const denied = await record(ctx, 'ledger-0000010', { kind: 'issue', tab: 'qc', title: 'x', observation: 'x' });
    expect(denied.status).toBe(403);
    expect((await ctx.agent('/ledger')).data.entries).toEqual([]);
  });

  it('focuses a report audit on that report and filters the ledger by time', async () => {
    const ctx = await setup();
    const run = await withRun(ctx);
    const evidence = [{ sandboxRunId: run.id, file: 'clusters.csv', locator: 'row cluster=2, column n', value: '12' }];
    const old = await record(ctx, 'ledger-0000030', { kind: 'finding', tab: 'cluster', title: 'Earlier claim',
      statement: 'Seen once.', confidence: 'medium', sampleSupport: 'one', evidence });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const report = await ctx.agent('/reports', { method: 'POST', body: { requestId: 'req-report-0030', title: 'New question' } });
    const reportId = report.data.report.id;
    const fresh = await record(ctx, 'ledger-0000031', { kind: 'finding', tab: 'cluster', title: 'New claim',
      statement: 'Cluster 2 has 12 cells.', confidence: 'high', sampleSupport: 'all', evidence });
    await ctx.agent(`/reports/${reportId}/sections`, { method: 'POST',
      body: { requestId: 'req-section-0030', key: 'results', heading: 'Results', body: `Cluster 2 [F:${fresh.data.entry.id}].` } });

    const scoped = (await ctx.agent(`/ledger/audit?reportId=${reportId}`)).data;
    expect(scoped.gaps.some((gap) => gap.entryIds.includes(old.data.entry.id))).toBe(false);
    expect(scoped.earlierWork).toMatchObject({ review: 1, info: 1 });
    expect(scoped.findings).toBeUndefined();
    expect(scoped.entryCounts.findings).toBe(2);
    const full = (await ctx.agent(`/ledger/audit?reportId=${reportId}&detail=full`)).data;
    expect(full.gaps.some((gap) => gap.code === 'FINDING_SINGLE_SAMPLE')).toBe(true);
    expect(full.findings).toHaveLength(2);

    const since = old.data.entry.createdAt;
    expect((await ctx.agent(`/ledger?since=${encodeURIComponent(since)}`)).data.entries.map((e) => e.id)).toEqual([fresh.data.entry.id]);
    expect((await ctx.agent('/ledger?since=yesterday')).data.code).toBe('INVALID_INPUT');
  });

  it('separates earlier sessions in the audit, files runs by analysis, and keeps the notebook brief', async () => {
    const ctx = await setup({ limits: { maxOutstandingRuns: 3 }, sandbox: { maxRuns: 5 } });
    const oldRun = await withRun(ctx);
    const evidence = [{ sandboxRunId: oldRun.id, file: 'clusters.csv', locator: 'row cluster=2, column n', value: '12' }];
    const old = await record(ctx, 'ledger-0000040', { kind: 'finding', tab: 'cluster', title: 'Earlier claim',
      statement: 'Seen once.', confidence: 'medium', sampleSupport: 'one', evidence });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const since = new Date().toISOString();

    const all = (await ctx.agent('/ledger/audit')).data;
    expect(all.gaps.some((gap) => gap.code === 'FINDING_SINGLE_SAMPLE')).toBe(true);
    expect(all.earlierWork).toBeNull();
    const session = (await ctx.agent(`/ledger/audit?since=${encodeURIComponent(since)}`)).data;
    expect(session.gaps.some((gap) => gap.entryIds.includes(old.data.entry.id) || gap.entryIds.includes(oldRun.id))).toBe(false);
    expect(session.earlierWork).toMatchObject({ since, review: 2 });
    expect(session.gaps.some((gap) => gap.severity === 'blocker')).toBe(true);
    expect((await ctx.agent('/ledger/audit?since=yesterday')).data.code).toBe('INVALID_INPUT');

    // A run from this session is listed again; the earlier one is not.
    const newRun = (await submit(ctx, 'req-sandbox-0040')).data.run;
    await completeSandboxJob(ctx, await jobIdOf(newRun.id), { 'clusters.csv': 'cluster,n\n1,10\n' });
    const later = (await ctx.agent(`/ledger/audit?since=${encodeURIComponent(since)}`)).data;
    const runGap = later.gaps.find((gap) => gap.code === 'RUN_NOT_INTERPRETED');
    expect(runGap.entryIds).toEqual([newRun.id]);

    const runs = (await ctx.agent(`/runs?analysisObjectId=${ctx.object.id}`)).data;
    expect(runs.runs.map((item) => item.madeAs)).toEqual(expect.arrayContaining([oldRun.id, newRun.id]));
    expect(runs.runs.every((item) => item.analysisObjectId === ctx.object.id || item.resultAnalysisObjectId === ctx.object.id)).toBe(true);
    expect((await ctx.agent('/runs?analysisObjectId=ao_000000000000000000000000')).data.runs).toEqual([]);
    const listed = (await ctx.agent('/runs')).data.runs.find((item) => item.madeAs === newRun.id);
    expect(listed).toMatchObject({ origin: 'agent', jobType: 'expert.r.v1' });
    expect((await ctx.agent('/runs?analysisObjectId=nope')).data.code).toBe('INVALID_INPUT');

    const brief = (await ctx.agent('/notebook?detail=brief')).data;
    expect(brief.detail).toBe('brief');
    const ledgerCell = brief.cells.find((cell) => cell.kind === 'ledger');
    expect(ledgerCell).toMatchObject({ id: old.data.entry.id, entryKind: 'finding', title: 'Earlier claim' });
    expect(ledgerCell.evidence).toBeUndefined();
    const latest = (await ctx.agent('/notebook?detail=brief&limit=1')).data;
    expect(latest.cells).toHaveLength(1);
    expect(latest.omitted).toBe(brief.cells.length - 1);
  });

  it('appends the audit to the report export and asks the reviewer to acknowledge open gaps before finalizing', async () => {
    const ctx = await setup();
    const run = await withRun(ctx);
    const evidence = [{ sandboxRunId: run.id, file: 'clusters.csv', locator: 'column n', value: '10, 12' }];
    const finding = await record(ctx, 'ledger-0000020', { kind: 'finding', tab: 'cluster', title: 'Two clusters',
      statement: 'Two clusters of 10 and 12 cells.', confidence: 'high', sampleSupport: 'one', evidence });
    const report = await ctx.agent('/reports', { method: 'POST', body: { requestId: 'req-report-0020', title: 'PBMC clustering' } });
    const reportId = report.data.report.id;
    const section = await ctx.agent(`/reports/${reportId}/sections`, { method: 'POST',
      body: { requestId: 'req-section-0020', key: 'results', heading: 'Results', body: `Two clusters [F:${finding.data.entry.id}].` } });

    const agentAudit = await ctx.agent(`/ledger/audit?reportId=${reportId}`);
    expect(agentAudit.data.citations).toEqual({ cited: 1, unknown: [], uncitedFindings: [] });
    expect(agentAudit.data.uncitedRuns).toEqual([]);
    expect(agentAudit.data.gaps.filter((gap) => gap.code === 'CHECK_MISSING')).toHaveLength(CHECKLIST_KEYS.length);
    // The run is cited by a finding but no interpretation says what it showed.
    expect(agentAudit.data.gaps.filter((gap) => gap.severity === 'review').map((gap) => gap.code)).toContain('RUN_NOT_INTERPRETED');

    const shown = await api(server, `${ctx.base}/agent-reports/${reportId}`, { token: ctx.sponsor.token });
    expect(shown.data.ledgerAudit.counts.blocker).toBe(CHECKLIST_KEYS.length);
    await api(server, `${ctx.base}/agent-reports/${reportId}/reviews`, { method: 'POST', token: ctx.sponsor.token,
      body: { sectionId: section.data.section.id, decision: 'approved' } });
    const finalize = (body) => api(server, `${ctx.base}/agent-reports/${reportId}/finalize`, { method: 'POST', token: ctx.sponsor.token, body });
    const blocked = await finalize({});
    expect(blocked.status).toBe(409);
    expect(blocked.data.code).toBe('LEDGER_GAPS_OPEN');
    expect(blocked.data.details.gaps).toHaveLength(CHECKLIST_KEYS.length);
    const done = await finalize({ acknowledgeLedgerGaps: true });
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    const { rows } = await db.query("SELECT action FROM automation_audit_events WHERE target_id = $1 AND action LIKE 'report.finalized%'", [reportId]);
    expect(rows.map((row) => row.action)).toEqual(['report.finalized-with-ledger-gaps']);

    const exported = (await api(server, `${ctx.base}/agent-reports/${reportId}/export`, { token: ctx.sponsor.token })).data;
    expect(exported).toContain(`_Analysis ledger: ${CHECKLIST_KEYS.length} blocking gap(s) and 2 item(s) to review; see the Audit section._`);
    expect(exported).toContain('## Audit');
    expect(exported).toContain(`| ${finding.data.entry.id} | Two clusters of 10 and 12 cells. | high | one | \`${run.id}:clusters.csv\` @ column n = 10, 12 |`);
  });

  it('leaves reports without a ledger unchanged', async () => {
    const ctx = await setup();
    const report = await ctx.agent('/reports', { method: 'POST', body: { requestId: 'req-report-0030', title: 'T' } });
    const shown = await api(server, `${ctx.base}/agent-reports/${report.data.report.id}`, { token: ctx.sponsor.token });
    expect(shown.data.ledgerAudit).toBeNull();
  });
});
