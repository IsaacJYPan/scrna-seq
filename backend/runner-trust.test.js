import { describe, it, expect } from 'vitest';

const trust = require('./workflowTrust/manifest');
const { currentReleases } = require('./workflowTrust/catalog');
const { createRunInspection } = require('./automation/inspection');
const { createTargetDirectory } = require('./executors/targets');

// A runner's R reports a local-install identity: a digest of its R home and
// installed packages in place of an image digest.
const runnerRuntime = { schema: 'cairn.workflow-runtime.v1', imageDigest: `sha256:${'c'.repeat(64)}`, rVersion: '4.3.3', packages: [{ name: 'Seurat', version: '5.1.0' }] };
const roots = new Set(['plumber.R', 'run.R', 'expert-runner.R', 'private-kernel-init.R', 'generate-demo-template.R']);

function serviceSource(release) {
  return release.definition.trust.source.filter((f) => f.path.startsWith('r-backend/lib/') || roots.has(f.path.replace(/^r-backend\//, '')));
}

describe('agent plans pinned to a connected computer', () => {
  const release = currentReleases()[0];
  const attestation = { runnerId: 'runner_' + 'a'.repeat(24), manifest: { ...runnerRuntime, source: serviceSource(release) } };

  it('pins the runtime the computer reports and names the computer', () => {
    const pin = trust.runnerRuntimePin(release, attestation);
    expect(pin.runtime.rVersion).toBe('4.3.3');
    expect(pin.runtimeSource).toEqual({ kind: 'runner', runnerId: attestation.runnerId });
  });

  it('refuses a computer with edited analysis code or an unpinnable runtime', () => {
    expect(() => trust.runnerRuntimePin(release, { ...attestation, manifest: { ...runnerRuntime, source: [] } }))
      .toThrow(expect.objectContaining({ code: 'WORKFLOW_SOURCE_CHANGED' }));
    expect(() => trust.runnerRuntimePin(release, { ...attestation, manifest: { ...attestation.manifest, imageDigest: '' } }))
      .toThrow(expect.objectContaining({ code: 'WORKFLOW_RUNTIME_REQUIRED' }));
  });

  it('runs only on the pinned computer, with the same runtime, without a server pin', async () => {
    const pin = trust.runnerRuntimePin(release, attestation);
    const plan = { release: { id: release.id, digest: release.digest }, trust: { ...release.definition.trust, ...pin } };
    const db = { getAgentRunTrustForJob: async () => plan };
    const reply = async () => ({ status: 200, body: attestation.manifest });
    await expect(trust.verifyJobTrust(db, { id: 'job_a', agentRun: true, runnerId: attestation.runnerId }, reply)).resolves.toBeUndefined();
    await expect(trust.verifyJobTrust(db, { id: 'job_a', agentRun: true, runnerId: 'runner_' + 'b'.repeat(24) }, reply))
      .rejects.toMatchObject({ code: 'WORKFLOW_RUNTIME_MISMATCH' });
    await expect(trust.verifyJobTrust(db, { id: 'job_a', agentRun: true, runnerId: null }, reply))
      .rejects.toMatchObject({ code: 'WORKFLOW_RUNTIME_MISMATCH' });
    await expect(trust.verifyJobTrust(db, { id: 'job_a', agentRun: true, runnerId: attestation.runnerId },
      async () => ({ status: 200, body: { ...attestation.manifest, packages: [{ name: 'Seurat', version: '5.2.0' }] } })))
      .rejects.toMatchObject({ code: 'WORKFLOW_RUNTIME_MISMATCH' });
  });
});

describe('agent inspection of runs people made', () => {
  const actor = { sponsorUserId: 1, delegation: { id: 'dlg_1', projectId: 'p1', disclosureProfile: 'labels' } };
  const jobId = 'job_' + '1'.repeat(24);
  const row = (over = {}) => ({
    id: jobId, job_type: 'seurat.multisample.v1', status: 'completed', dataset_id: 'ds_1', analysis_object_id: 'ao_in',
    result_analysis_object_id: 'ao_out', created_at: 't0', completed_at: 't1', display_name: 'clusters',
    metadata_json: JSON.stringify({ summary: { nClusters: 3, clusterSizes: [5, 3, 2], secretPath: '/data/x' } }), ...over,
  });

  it('returns the result summary of a completed run in the project', async () => {
    let params;
    const inspection = createRunInspection({ db: { query: async (sql, p) => { params = p; return { rows: [row()] }; } }, admission: {} });
    const out = await inspection.inspectHistory(actor, jobId);
    expect(params).toEqual([jobId, 'p1']);
    expect(out.run).toMatchObject({ id: jobId, origin: 'project-history', resultAnalysisObjectId: 'ao_out' });
    expect(out.summary).toMatchObject({ nClusters: 3, clusterSizes: [5, 3, 2] });
    expect(out.summary.secretPath).toBeUndefined();
  });

  it('refuses other disclosure profiles, unknown ids and unfinished runs', async () => {
    const inspection = createRunInspection({ db: { query: async () => ({ rows: [row({ status: 'failed', result_analysis_object_id: null })] }) }, admission: {} });
    await expect(inspection.inspectHistory({ ...actor, delegation: { ...actor.delegation, disclosureProfile: 'aggregate' } }, jobId))
      .rejects.toMatchObject({ code: 'DISCLOSURE_DENIED' });
    await expect(inspection.inspectHistory(actor, 'job_../x')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(inspection.inspectHistory(actor, jobId)).rejects.toMatchObject({ code: 'RESULT_NOT_READY' });
  });
});

describe('compute targets for a sponsor with a runner', () => {
  const executor = { status: async () => ({ configured: false, available: false, reason: 'not configured' }), config: {} };
  it('describes the local target as the sponsor\'s computer', async () => {
    const targets = createTargetDirectory({ db: {}, executor, describeLocal: async (userId) => ({ available: userId === 1, runner: { name: 'laptop' } }) });
    const local = (await targets.list(1)).targets.find((t) => t.name === 'local');
    expect(local).toMatchObject({ available: true, runner: { name: 'laptop' } });
    const plain = (await createTargetDirectory({ db: {}, executor }).list(1)).targets.find((t) => t.name === 'local');
    expect(plain.runner).toBeUndefined();
  });
});
