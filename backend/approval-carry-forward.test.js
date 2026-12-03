/**
 * Approvals across server updates. A release's digest covers everything,
 * including server JavaScript; its method digest covers what it computes (its
 * R, settings, inputs, outputs and the pinned R installation). An update that
 * leaves the method unchanged keeps the project's approval and its studies;
 * one that changes it asks again and says what changed.
 *
 * The "older release" is a row written the way an earlier server version
 * registered it, with an approval and a study on it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';

const config = require('./config');
const db = require('./pgDatabase');
const storage = require('./storage');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');
const { currentReleases, methodIdentity, describeMethodChanges } = require('./workflowTrust/catalog');
const { useWorkflowRuntimeProfile } = require('./_workflowRuntimeFixture');

const CONFIGURED = config.hasPostgresConnection();
const CAPS = ['metadata.read', 'results.read', 'workflow.plan', 'workflow.executeApproved'];

describe('method identity', () => {
  const definition = {
    key: 'k-test', version: '1', jobType: 'x.v1', parameterSchema: { a: { type: 'int', min: 1, max: 2 } },
    inputs: [], outputs: [], resources: { cpus: 1 }, validation: [], selectableMetrics: [],
  };
  const trust = {
    source: [{ path: 'r-backend/lib/a.R', sha256: '1' }, { path: 'backend/server-only.js', sha256: '2' }],
    runtime: { rVersion: '4.4.0' },
  };
  const handler = [{ path: 'backend/handler.js', sha256: '3' }, { path: 'r-backend/lib/a.R', sha256: '1' }];
  const id = (d = definition, h = handler, t = trust) => JSON.stringify(methodIdentity(d, h, t));

  it('ignores server JavaScript but not R, settings or the R installation', () => {
    expect(id(definition, [{ ...handler[0], sha256: '9' }, handler[1]])).toBe(id());
    expect(id(definition, handler, { ...trust, source: [trust.source[0], { ...trust.source[1], sha256: '9' }] })).toBe(id());
    expect(id(definition, [handler[0], { ...handler[1], sha256: '9' }],
      { ...trust, source: [{ ...trust.source[0], sha256: '9' }, trust.source[1]] })).not.toBe(id());
    expect(id({ ...definition, parameterSchema: { a: { type: 'int', min: 1, max: 3 } } })).not.toBe(id());
    expect(id(definition, handler, { ...trust, runtime: { rVersion: '4.5.0' } })).not.toBe(id());
  });

  it('describes what changed between two releases', () => {
    const before = { parameterSchema: definition.parameterSchema, handler, trust, methodDigest: 'a' };
    expect(describeMethodChanges(before, { ...before, handler: [{ ...handler[0], sha256: '9' }, handler[1]] })).toEqual([]);
    expect(describeMethodChanges(before, {
      ...before, parameterSchema: {}, handler: [handler[0], { ...handler[1], sha256: '9' }],
      trust: { ...trust, source: [{ ...trust.source[0], sha256: '9' }], runtime: null },
    })).toEqual(['Settings', 'R code: r-backend/lib/a.R', 'R installation or packages']);
  });

  it('gives every current release a method digest that differs from its release digest', () => {
    for (const release of currentReleases()) {
      expect(release.methodDigest, release.key).toMatch(/^[0-9a-f]{64}$/);
      expect(release.definition.methodDigest).toBe(release.methodDigest);
    }
  });
});

describe.skipIf(!CONFIGURED)('approvals across server updates', () => {
  let server;
  let restoreRuntime;
  let savedRateLimit;

  beforeAll(async () => {
    savedRateLimit = process.env.DISABLE_RATE_LIMIT;
    process.env.DISABLE_RATE_LIMIT = 'true';
    restoreRuntime = useWorkflowRuntimeProfile();
    server = await startServer();
  });
  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.close();
    if (restoreRuntime) restoreRuntime();
    if (savedRateLimit === undefined) delete process.env.DISABLE_RATE_LIMIT; else process.env.DISABLE_RATE_LIMIT = savedRateLimit;
  });
  beforeEach(async () => { await db.resetSchemaForTests(); });

  // A project whose approval and study sit on an earlier release of the QC
  // pipeline. `older` adjusts that release's recorded definition.
  async function projectOnOlderRelease(older = (definition) => definition) {
    const current = currentReleases().find((r) => r.key === 'seurat-qc-cluster');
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
    const object = await db.createProjectAnalysisObject(sponsor.user.id, project.id, {
      datasetId, objectType: 'matrix', displayName: 'pbmc.h5',
      metadata: { source: 'dataset', datasetId, fileType: 'tenx_h5', scientific_output: false, studyInput: true },
    });
    const oldDigest = 'e'.repeat(64);
    const oldId = `rel_${oldDigest.slice(0, 24)}`;
    const definition = older({ ...current.definition, handler: current.definition.handler.map((h) => (
      h.path.endsWith('.js') ? { ...h, sha256: '0'.repeat(64) } : h)) });
    await db.query(
      `INSERT INTO workflow_releases (id, release_key, version, job_type, digest, definition_json, status)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'current')`,
      [oldId, current.key, current.version, current.jobType, oldDigest, JSON.stringify(definition)]
    );
    const approvalId = `wfa_${'1'.repeat(24)}`;
    await db.query(
      `INSERT INTO workflow_approvals (id, project_id, release_id, release_digest, approved_by_user_id, note, origin_approval_id)
       VALUES ($1, $2, $3, $4, $5, 'Reviewed.', $1)`,
      [approvalId, project.id, oldId, oldDigest, sponsor.user.id]
    );
    const studyId = `study_${'2'.repeat(24)}`;
    await db.query(
      `INSERT INTO study_envelopes (id, project_id, created_by_user_id, name, objective, release_id, approval_id, inputs_json,
         protected_json, variations_json, max_trials, max_outstanding_runs, max_cpu_seconds)
       VALUES ($1, $2, $3, 'Resolution sweep', '', $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, 3, 1, 10800)`,
      [studyId, project.id, sponsor.user.id, oldId, approvalId,
        JSON.stringify([{ datasetId, datasetSha256: 'b'.repeat(64), analysisObjectId: object.id }]),
        JSON.stringify({ minCells: 3, normalizationMethod: 'LogNormalize' }), JSON.stringify({ clusterResolution: [0.5, 0.8] })]
    );
    const base = `/api/projects/${project.id}`;
    return { current, sponsor, project, base, datasetId, oldId, approvalId, studyId };
  }

  const releaseOf = (list, key) => list.data.releases.find((r) => r.key === key);
  const studyOf = async (ctx) => (await api(server, `${ctx.base}/studies/${ctx.studyId}`, { token: ctx.sponsor.token })).data;

  it('keeps the approval and the study when only server code changed, and plans on the new release', async () => {
    const ctx = await projectOnOlderRelease();
    const list = await api(server, `${ctx.base}/workflow-releases`, { token: ctx.sponsor.token });
    expect(list.status).toBe(200);
    const release = releaseOf(list, 'seurat-qc-cluster');
    expect(release.id).toBe(ctx.current.id);
    expect(release.approval).toMatchObject({ approvedByUserId: ctx.sponsor.user.id, carriedForward: { automatic: true, fromApprovalId: ctx.approvalId } });
    expect(release.previousApproval).toBeNull();

    const study = await studyOf(ctx);
    expect(study).toMatchObject({ releaseId: ctx.oldId, currentReleaseId: ctx.current.id, runnable: true });

    const delegation = await api(server, `${ctx.base}/agent-delegations`, {
      method: 'POST', token: ctx.sponsor.token, body: { agentName: 'Analyst', capabilities: CAPS, limits: { maxOutstandingRuns: 1 } },
    });
    expect(delegation.status).toBe(201);
    const planned = await api(server, `/api/automation/v1/projects/${ctx.project.id}/plans`, {
      method: 'POST', headers: { Authorization: `Bearer ${delegation.data.credential.token}` },
      body: { studyId: ctx.studyId, datasetId: ctx.datasetId, choices: { clusterResolution: 0.5 } },
    });
    expect(planned.status, JSON.stringify(planned.data)).toBe(201);
    expect(planned.data.plan.release).toMatchObject({ id: ctx.current.id, digest: ctx.current.digest });
    expect(planned.data.plan.approvalId).toBe(release.approval.id);

    // Revoking the carried approval revokes the decision it came from too.
    const revoked = await api(server, `${ctx.base}/workflow-approvals/${release.approval.id}/revoke`, { method: 'POST', token: ctx.sponsor.token });
    expect(revoked.status).toBe(200);
    const { rows } = await db.query('SELECT id FROM workflow_approvals WHERE project_id = $1 AND revoked_at IS NULL', [ctx.project.id]);
    expect(rows).toEqual([]);
    expect(await studyOf(ctx)).toMatchObject({ runnable: false });
  });

  it('carries approvals of releases recorded before method digests existed when their method is unchanged', async () => {
    const ctx = await projectOnOlderRelease((definition) => {
      const legacy = { ...definition };
      delete legacy.methodDigest;
      return legacy;
    });
    const list = await api(server, `${ctx.base}/workflow-releases`, { token: ctx.sponsor.token });
    expect(releaseOf(list, 'seurat-qc-cluster').approval).toMatchObject({ carriedForward: { automatic: true, fromApprovalId: ctx.approvalId } });
    expect(await studyOf(ctx)).toMatchObject({ runnable: true, currentReleaseId: ctx.current.id });
  });

  it('does not carry a recorded release whose R differs, even without a method digest', async () => {
    const ctx = await projectOnOlderRelease((definition) => {
      const legacy = { ...definition, handler: definition.handler.map((h) => (h.path.endsWith('.R') ? { ...h, sha256: '9'.repeat(64) } : h)) };
      delete legacy.methodDigest;
      return legacy;
    });
    const list = await api(server, `${ctx.base}/workflow-releases`, { token: ctx.sponsor.token });
    expect(releaseOf(list, 'seurat-qc-cluster').approval).toBeNull();
  });

  it('asks again when the analysis changed, says what changed, and moves studies only if their settings still apply', async () => {
    const ctx = await projectOnOlderRelease((definition) => ({
      ...definition,
      methodDigest: 'f'.repeat(64),
      handler: definition.handler.map((h) => (h.path.endsWith('seuratPipelineCore.R') ? { ...h, sha256: '9'.repeat(64) } : h)),
    }));
    const list = await api(server, `${ctx.base}/workflow-releases`, { token: ctx.sponsor.token });
    const release = releaseOf(list, 'seurat-qc-cluster');
    expect(release.approval).toBeNull();
    expect(release.previousApproval.changes).toEqual(['R code: r-backend/lib/seuratPipelineCore.R']);
    expect(await studyOf(ctx)).toMatchObject({ runnable: false });

    const approved = await api(server, `${ctx.base}/workflow-releases/${release.id}/approve`, {
      method: 'POST', token: ctx.sponsor.token, body: { digest: release.digest },
    });
    expect(approved.status).toBe(201);
    expect(approved.data.approval.carriedForward).toMatchObject({ automatic: false, fromApprovalId: ctx.approvalId });
    expect(await studyOf(ctx)).toMatchObject({ runnable: true, currentReleaseId: release.id });
  });

  it('does not move studies to a re-approved release whose settings changed', async () => {
    const ctx = await projectOnOlderRelease((definition) => ({
      ...definition,
      methodDigest: 'f'.repeat(64),
      parameterSchema: { ...definition.parameterSchema, retired: { type: 'bool' } },
    }));
    const list = await api(server, `${ctx.base}/workflow-releases`, { token: ctx.sponsor.token });
    const release = releaseOf(list, 'seurat-qc-cluster');
    expect(release.previousApproval.changes).toContain('Settings');
    const approved = await api(server, `${ctx.base}/workflow-releases/${release.id}/approve`, {
      method: 'POST', token: ctx.sponsor.token, body: { digest: release.digest },
    });
    expect(approved.status).toBe(201);
    expect(approved.data.approval.carriedForward).toBeNull();
    expect(await studyOf(ctx)).toMatchObject({ runnable: false });
  });
});
