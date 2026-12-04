/**
 * Agent sandbox runs on the Slurm target, and target qualification.
 *
 * A fake Slurm runs each job script for real (FAKE_SLURM_MODE=exec), and a
 * stand-in for the sandbox container command plays the R process. The real
 * server, worker, Expert R handler, storage, and database are used.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./pgDatabase');
const storage = require('./storage');
const { installFakeSlurm, FAKE_SLURM_SUPPORTED } = require('./_fakeSlurm');
const { createJobWorker } = require('./jobWorker');
const { createSlurmExecutor } = require('./executors/slurm');
const { qualifySlurmTarget, sandboxReadiness } = require('./executors/slurmQualification');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');

const CONFIGURED = config.hasPostgresConnection();
const CAPS = ['metadata.read', 'results.read', 'development.executeCandidate'];
const silentLogger = () => ({ info() {}, warn() {}, error() {} });
const provider = storage.createLocalStorageProvider();
const saved = {};
let server;
let fake;

beforeAll(async () => {
  if (!CONFIGURED) return;
  for (const key of ['DISABLE_RATE_LIMIT', 'EXPERT_R_ACCESS_POLICY', 'COMPUTE_TARGET_STATUS_TTL_MS']) saved[key] = process.env[key];
  process.env.DISABLE_RATE_LIMIT = 'true';
  process.env.COMPUTE_TARGET_STATUS_TTL_MS = '1';
  delete process.env.EXPERT_R_ACCESS_POLICY;
  server = await startServer();
});
afterAll(async () => {
  if (!CONFIGURED) return;
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.close();
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});
beforeEach(async () => {
  if (!CONFIGURED) return;
  await db.resetSchemaForTests();
  fake = installFakeSlurm();
  process.env.FAKE_SLURM_MODE = 'exec';
  process.env.SLURM_SANDBOX_EXEC = path.join(fake.base, 'bin', 'fake-sandbox');
  process.env.SLURM_SANDBOX_IMAGE_DIGEST = `sha256:${'d'.repeat(64)}`;
  delete process.env.FAKE_PROBE_JSON;
});
afterEach(() => {
  if (!CONFIGURED) return;
  fake.restore();
  for (const key of ['FAKE_SLURM_MODE', 'SLURM_SANDBOX_EXEC', 'SLURM_SANDBOX_IMAGE_DIGEST', 'FAKE_PROBE_JSON']) delete process.env[key];
});

const qualify = () => qualifySlurmTarget({ db, executor: createSlurmExecutor({ db }), pollMs: 10, timeoutMs: 5000 });

async function setup() {
  const sponsor = await createUserWithToken({ email: 'hpc-sponsor@example.com', displayName: 'Sponsor' });
  const org = await db.createOrganizationForUser(sponsor.user.id, { name: 'Lab' });
  const project = await db.createProjectForUser(sponsor.user.id, { organizationId: org.id, name: 'Atlas' });
  const object = await db.createProjectAnalysisObject(sponsor.user.id, project.id, { objectType: 'seurat', displayName: 'Atlas' });
  // A real checkpoint file: it is copied to the cluster.
  const job = await db.createProjectJob(sponsor.user.id, project.id, { jobType: 'generic', analysisObjectId: object.id });
  const claim = await db.claimNextJob('seed', { allowedJobTypes: ['generic'], leaseSeconds: 30 });
  const key = `projects/${project.id}/checkpoints/${job.id}/checkpoint.rds`;
  const bytes = Buffer.from('checkpoint-bytes');
  fs.mkdirSync(path.dirname(provider.resolveKey(key)), { recursive: true });
  fs.writeFileSync(provider.resolveKey(key), bytes);
  await db.createCheckpointArtifactForJobByWorker(job.id, 'seed', claim.claimToken, {
    artifactType: 'checkpoint', resultAnalysisObjectId: object.id, internalStorageKey: key,
    checksumSha256: crypto.createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length,
  });
  await db.completeJobByWorker(job.id, 'seed', claim.claimToken);
  await db.setExpertRExecutorByEmail(sponsor.user.email, true);
  const base = `/api/projects/${project.id}`;
  const delegation = await api(server, `${base}/agent-delegations`, {
    method: 'POST', token: sponsor.token, body: { agentName: 'HPC agent', capabilities: CAPS, limits: { maxReservedCpuSeconds: 1000000 } },
  });
  const token = delegation.data.credential.token;
  const agent = (p, options = {}) => api(server, `/api/automation/v1/projects/${project.id}${p}`, {
    ...options, headers: { Authorization: `Bearer ${token}` },
  });
  const createSandbox = (body = {}) => api(server, `${base}/agent-sandboxes`, {
    method: 'POST', token: sponsor.token,
    body: { name: 'Cluster sandbox', analysisObjectIds: [object.id], executionTarget: 'slurm', cpusPerRun: 4, memoryGiBPerRun: 16, hoursPerRun: 2, ...body },
  });
  return { sponsor, project, object, base, agent, createSandbox };
}

function drain() {
  return createJobWorker({ db, logger: silentLogger(), storageProvider: provider, slurmExecutor: createSlurmExecutor({ db }) }).runOnce();
}

describe.skipIf(!CONFIGURED || !FAKE_SLURM_SUPPORTED)('Slurm qualification', () => {
  it('passes on a target that isolates the sandbox, and records the evidence', async () => {
    const result = await qualify();
    expect(result.checks.filter((c) => !c.passed)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(fake.scancels()).toHaveLength(1);
    const readiness = await sandboxReadiness(db, createSlurmExecutor({ db }).config);
    expect(readiness).toMatchObject({ ready: true });
    // Probe files are removed from the cluster afterwards.
    expect(fs.readdirSync(fake.remote).filter((d) => d.startsWith('qualify-'))).toEqual([]);
  });

  it('fails when the sandbox can reach the network or submit jobs, and blocks cluster sandboxes', async () => {
    process.env.FAKE_PROBE_JSON = JSON.stringify({ network_blocked: false, submission_blocked: false, credentials_hidden: true, input_read_only: true, writes_confined: true, reads_confined: true, cpus_visible: 2 });
    const result = await qualify();
    expect(result.passed).toBe(false);
    expect(result.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(['no-network', 'no-job-submission']);
    const ctx = await setup();
    const refused = await ctx.createSandbox();
    expect(refused.status).toBe(409);
    expect(refused.data).toMatchObject({ code: 'TARGET_UNQUALIFIED', error: 'The last qualification did not pass.' });
  });

  it('needs a new qualification when the container command changes', async () => {
    await qualify();
    process.env.SLURM_SANDBOX_EXEC = `${process.env.SLURM_SANDBOX_EXEC} --extra`;
    const readiness = await sandboxReadiness(db, createSlurmExecutor({ db }).config);
    expect(readiness).toMatchObject({ ready: false, reason: expect.stringMatching(/settings changed/) });
  });

  it('reports qualification with the compute targets', async () => {
    const directory = require('./executors/targets').createTargetDirectory({ db, ttlMs: 0 });
    const slurmTarget = async () => (await directory.list()).targets.find((t) => t.name === 'slurm');
    expect((await slurmTarget()).sandbox).toMatchObject({ ready: false, reason: expect.stringMatching(/not been qualified/) });
    await qualify();
    expect((await slurmTarget()).sandbox).toMatchObject({ ready: true, checks: expect.any(Array) });
  });
});

describe.skipIf(!CONFIGURED || !FAKE_SLURM_SUPPORTED)('agent sandbox runs on Slurm', () => {
  it('runs the agent script on the cluster with the sandbox reservation and returns validated draft outputs', async () => {
    await qualify();
    const ctx = await setup();
    const created = await ctx.createSandbox();
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    expect(created.data.sandbox).toMatchObject({ executionTarget: 'slurm', perRun: { cpus: 4, memoryMiB: 16384, maxWallSeconds: 7200 }, cpuSecondsPerRun: 28800 });
    const submitted = await ctx.agent(`/sandboxes/${created.data.sandbox.id}/runs`, {
      method: 'POST', body: { requestId: 'req-hpc-00001', title: 'Clusters', reason: 'No verified entry covers this step: checked seurat-markers and gene-figures.', tab: 'cluster', script: '# ---- Count ----\nwrite_table(table(obj$seurat_clusters), "clusters.csv")\n' },
    });
    expect(submitted.status, JSON.stringify(submitted.data)).toBe(201);
    const job = (await db.query('SELECT execution_target, parameters_json FROM jobs WHERE id = (SELECT job_id FROM agent_sandbox_runs WHERE id = $1)', [submitted.data.run.id])).rows[0];
    expect(job.execution_target).toBe('slurm');
    expect(JSON.parse(job.parameters_json).environment).toBeUndefined();

    await drain();
    const run = (await ctx.agent(`/sandbox-runs/${submitted.data.run.id}`)).data.run;
    expect(run.state, JSON.stringify(run)).toBe('draft_ready');
    expect(run.files.map((f) => f.name).sort()).toEqual(['clusters.csv', 'umap.png']);
    expect(run.console.join('\n')).toContain('Running the agent script');
    const table = await ctx.agent(`/sandbox-runs/${run.id}/files/clusters.csv`);
    expect(table.data.text).toBe('cluster,n\n0,40\n1,80\n');
    const jobDir = fs.readdirSync(fake.remote).find((d) => d.startsWith('job_'));
    const script = fs.readFileSync(path.join(fake.remote, jobDir, 'job.sh'), 'utf8');
    expect(script).toContain('#SBATCH --cpus-per-task=4');
    expect(script).toContain('#SBATCH --mem=16384M');
    expect(script).toContain('#SBATCH --time=02:00:00');
    expect(script).toMatch(/python3 \S+\/confine\.py --write \S+\/output --write \S+\/tmp --write \S+\/home --confine-reads --read \S+ -- Rscript --vanilla/);
    const result = await db.query("SELECT metadata_json FROM analysis_objects WHERE id = $1", [run.resultAnalysisObjectId]);
    expect(JSON.parse(result.rows[0].metadata_json)).toMatchObject({ resourcePolicyVersion: 'slurm-sandbox-policy.v1', sandboxImageDigest: `sha256:${'d'.repeat(64)}` });
  });

  it('runs a reviewed method or workflow step on the cluster and stores exactly its declared outputs', async () => {
    const ctx = await setup();
    const job = await db.createProjectJob(ctx.sponsor.user.id, ctx.project.id, { jobType: 'generic', analysisObjectId: ctx.object.id });
    const put = (key, text) => {
      fs.mkdirSync(path.dirname(provider.resolveKey(key)), { recursive: true });
      fs.writeFileSync(provider.resolveKey(key), text);
      return { sizeBytes: Buffer.byteLength(text), checksumSha256: crypto.createHash('sha256').update(text).digest('hex') };
    };
    const checkpointKey = `projects/${ctx.project.id}/checkpoints/${job.id}/object.rds`;
    const checkpoint = put(checkpointKey, 'checkpoint');
    const stepInputKey = `projects/${ctx.project.id}/artifacts/${job.id}/earlier-table.rds`;
    const stepInput = { id: `eri_${'3'.repeat(24)}`, originalFilename: `eri_${'3'.repeat(24)}.rds`, internalStorageKey: stepInputKey, ...put(stepInputKey, 'table') };
    const outputStorageKey = `projects/${ctx.project.id}/artifacts/${job.id}/trusted-method`;
    const executor = createSlurmExecutor({ db });
    const request = {
      jobId: job.id, script: '# fake-outputs: summary.json table-out.rds\n', profileId: 'reviewed', outputStorageKey,
      checkpointStorageKey: checkpointKey, checkpointChecksumSha256: checkpoint.checksumSha256, checkpointSizeBytes: checkpoint.sizeBytes,
      privateInputs: [stepInput], workflowOutputs: { summary: { name: 'summary.json' }, table: { name: 'table-out.rds' } },
      resources: { cpus: 1, memoryMiB: 1024, maxWallSeconds: 600 }, provider,
      heartbeat: async () => {}, log: async () => {}, isCanceled: async () => false,
    };
    const result = await executor.runExpertR(request);
    expect(result).toMatchObject({ saved: true, profileId: 'reviewed', resourcePolicyVersion: 'slurm-sandbox-policy.v1' });
    expect(result.workflowFiles.map((f) => f.storageKey)).toEqual([`${outputStorageKey}-summary.json`, `${outputStorageKey}-table-out.rds`]);
    // The earlier step's output was staged under its id for the method to read.
    expect(fs.readFileSync(provider.resolveKey(`${outputStorageKey}-summary.json`), 'utf8')).toContain(`${stepInput.id}.rds`);
    expect(require('./expertR').WORKFLOW_SANDBOX_POLICY_VERSIONS).toContain('slurm-sandbox-policy.v1');

    // Anything other than exactly the declared files is refused.
    const extra = await executor.runExpertR({ ...request, jobId: (await db.createProjectJob(ctx.sponsor.user.id, ctx.project.id, { jobType: 'generic', analysisObjectId: ctx.object.id })).id,
      outputStorageKey: `${outputStorageKey}-2`, workflowOutputs: { summary: { name: 'summary.json' } } }).catch((e) => e);
    expect(extra.code).toBe('EXPERT_R_RESULT_INVALID');
  });

  it('accepts reviewed methods for the cluster only when its sandbox is configured, and keeps them off runners', async () => {
    const ctx = await setup();
    const submit = () => db.createProjectJob(ctx.sponsor.user.id, ctx.project.id, {
      jobType: 'trusted.method.v1', analysisObjectId: ctx.object.id, executionTarget: 'slurm',
      parameters: { method: require('./workflowTrust/trustedMethods').loadLibrary().methods[0].key, values: {} },
    });
    const queued = await submit().catch((e) => e);
    expect(queued.code, queued.message).toBeUndefined();
    expect((await db.query('SELECT execution_target, runner_id FROM jobs WHERE id = $1', [queued.id])).rows[0]).toEqual({ execution_target: 'slurm', runner_id: null });
    delete process.env.SLURM_SANDBOX_EXEC;
    await expect(submit()).rejects.toMatchObject({ code: 'TARGET_UNAVAILABLE' });
  });

  it('records a failing script with the R console tail', async () => {
    await qualify();
    const ctx = await setup();
    const created = await ctx.createSandbox();
    const submitted = await ctx.agent(`/sandboxes/${created.data.sandbox.id}/runs`, {
      method: 'POST', body: { requestId: 'req-hpc-00002', title: 'Broken', reason: 'No verified entry covers this step: checked seurat-markers and gene-figures.', tab: 'cluster', script: 'stop("nope")\n' },
    });
    await drain();
    const run = (await ctx.agent(`/sandbox-runs/${submitted.data.run.id}`)).data.run;
    expect(run.state).toBe('failed');
    expect(run.console.join('\n')).toContain('boom');
  });

  it('rejects outputs with links or too many files', async () => {
    await qualify();
    const ctx = await setup();
    const created = await ctx.createSandbox();
    const submitted = await ctx.agent(`/sandboxes/${created.data.sandbox.id}/runs`, {
      method: 'POST', body: { requestId: 'req-hpc-00003', title: 'Link', reason: 'No verified entry covers this step: checked seurat-markers and gene-figures.', tab: 'cluster', script: 'x <- 1\n' },
    });
    // Replace the stand-in so this run leaves a symlink in its outputs.
    fs.writeFileSync(process.env.SLURM_SANDBOX_EXEC, '#!/bin/bash\nln -s /etc/passwd "${@: -1}/output/passwd.txt"\n', { mode: 0o755 });
    await drain();
    const run = (await ctx.agent(`/sandbox-runs/${submitted.data.run.id}`)).data.run;
    expect(run.state).toBe('failed');
    expect(run.files).toEqual([]);
  });

  it('lets the agent browse, read and stage only the remote folders a person pinned', async () => {
    await qualify();
    const ctx = await setup();
    const data = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tro-remote-data-'));
    const rootPath = path.join(data, 'lab', 'pbmc');
    fs.mkdirSync(path.join(rootPath, 'filtered'), { recursive: true });
    fs.writeFileSync(path.join(rootPath, 'samples.csv'), 'sample,condition\nA,ctrl\n');
    fs.writeFileSync(path.join(rootPath, 'filtered', 'matrix.h5'), 'H5DATA');
    fs.writeFileSync(path.join(data, 'secret.txt'), 'private');
    fs.symlinkSync(path.join(data, 'secret.txt'), path.join(rootPath, 'escape.txt'));
    try {
      const local = await ctx.createSandbox({ executionTarget: 'local', cpusPerRun: undefined, memoryGiBPerRun: undefined,
        hoursPerRun: undefined, remoteRoots: [{ name: 'raw', path: rootPath }] });
      expect(local.status).toBe(400);
      const missing = await ctx.createSandbox({ remoteRoots: [{ name: 'raw', path: `${rootPath}/nope` }] });
      expect(missing.status).toBe(409);

      const created = await ctx.createSandbox({ remoteRoots: [{ name: 'raw', path: rootPath }] });
      expect(created.status, JSON.stringify(created.data)).toBe(201);
      expect(created.data.sandbox.remoteRoots).toEqual([{ name: 'raw', path: rootPath }]);
      const sandboxId = created.data.sandbox.id;
      const seen = await ctx.agent(`/sandboxes/${sandboxId}`);
      expect(seen.data.sandbox.remoteRoots).toEqual([{ name: 'raw' }]);

      const listing = await ctx.agent(`/sandboxes/${sandboxId}/remote/raw`);
      expect(listing.status, JSON.stringify(listing.data)).toBe(200);
      expect(listing.data.entries.map((entry) => entry.name)).toEqual(['filtered', 'escape.txt', 'samples.csv']);
      const text = await ctx.agent(`/sandboxes/${sandboxId}/remote/raw/file?path=samples.csv`);
      expect(text.data).toMatchObject({ kind: 'text', text: 'sample,condition\nA,ctrl\n' });
      const escape = await ctx.agent(`/sandboxes/${sandboxId}/remote/raw/file?path=escape.txt`);
      expect(escape.status).toBe(403);
      expect(escape.data.code).toBe('REMOTE_PATH_OUTSIDE_ROOT');
      expect((await ctx.agent(`/sandboxes/${sandboxId}/remote/raw/file?path=..%2Fsecret.txt`)).status).toBe(400);
      expect((await ctx.agent(`/sandboxes/${sandboxId}/remote/other`)).status).toBe(404);
      const audit = await db.query(
        `SELECT action, decision, reason_code FROM automation_audit_events WHERE action LIKE 'sandbox.remote-%' ORDER BY created_at`);
      expect(audit.rows).toEqual([
        { action: 'sandbox.remote-listed', decision: 'allowed', reason_code: null },
        { action: 'sandbox.remote-read', decision: 'allowed', reason_code: null },
        { action: 'sandbox.remote-read', decision: 'denied', reason_code: 'REMOTE_PATH_OUTSIDE_ROOT' },
      ]);

      const refused = await ctx.agent(`/sandboxes/${sandboxId}/runs`, {
        method: 'POST', body: { requestId: 'req-remote-0001', title: 'Escape', tab: 'explore', reason: 'Checked the verified catalog for a matching workflow.', script: 'x <- 1\n', remoteInputs: [{ root: 'raw', path: 'escape.txt' }] },
      });
      expect(refused.status).toBe(403);
      const submitted = await ctx.agent(`/sandboxes/${sandboxId}/runs`, {
        method: 'POST', body: { requestId: 'req-remote-0002', title: 'Load counts', tab: 'qc', reason: 'Checked the verified catalog for a matching workflow.',
          script: 'counts <- Read10X_h5(input_path("raw/filtered/matrix.h5"))\n', remoteInputs: [{ root: 'raw', path: 'filtered/matrix.h5' }] },
      });
      expect(submitted.status, JSON.stringify(submitted.data)).toBe(201);
      expect(submitted.data.run.remoteInputs).toEqual([{ root: 'raw', path: 'filtered/matrix.h5' }]);
      await drain();
      const run = (await ctx.agent(`/sandbox-runs/${submitted.data.run.id}`)).data.run;
      expect(run.state, JSON.stringify(run)).toBe('draft_ready');
      const jobDir = fs.readdirSync(fake.remote).find((d) => d.startsWith('job_'));
      const manifest = JSON.parse(fs.readFileSync(path.join(fake.remote, jobDir, 'work', 'input', 'input-manifest.json'), 'utf8'));
      expect(manifest).toEqual([{ id: 'remote-0', name: 'raw/filtered/matrix.h5', filename: 'remote-0-matrix.h5', sizeBytes: 6,
        checksumSha256: crypto.createHash('sha256').update('H5DATA').digest('hex') }]);
      expect(fs.readFileSync(path.join(fake.remote, jobDir, 'work', 'input', 'files', 'remote-0-matrix.h5'), 'utf8')).toBe('H5DATA');
      const staged = await db.query('SELECT root_name, relative_path, size_bytes FROM agent_sandbox_remote_inputs WHERE run_id = $1', [run.id]);
      expect(staged.rows).toEqual([{ root_name: 'raw', relative_path: 'filtered/matrix.h5', size_bytes: '6' }]);

      // The person reviewing sees the run's remote inputs and review flags.
      const human = await api(server, `${ctx.base}/agent-sandboxes/${sandboxId}`, { token: ctx.sponsor.token });
      const reviewed = human.data.sandbox.runs.find((r) => r.id === run.id);
      expect(reviewed.remoteInputs).toEqual([{ root: 'raw', path: 'filtered/matrix.h5' }]);
      expect(Object.keys(reviewed), JSON.stringify(Object.keys(reviewed))).toContain("reviewFlags");
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
});
