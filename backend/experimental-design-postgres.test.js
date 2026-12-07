import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const config = require('./config');
const db = require('./pgDatabase');
const design = require('./experimentalDesign');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');

const CONFIGURED = config.hasPostgresConnection();

async function seed() {
  const owner = await db.createUser('design-owner@example.com', 'password123', 'Owner');
  const viewer = await db.createUser('design-viewer@example.com', 'password123', 'Viewer');
  const org = await db.createOrganizationForUser(owner.id, { name: 'Design lab' });
  const project = await db.createProjectForUser(owner.id, { organizationId: org.id, name: 'Replicated study' });
  await db.addProjectMemberByEmail(project.id, viewer.email, 'viewer', 'owner');
  const object = await db.createProjectAnalysisObject(owner.id, project.id, { objectType: 'seurat', displayName: 'Merged samples' });
  return { owner, viewer, project, object };
}

afterAll(async () => { if (CONFIGURED) await db.close(); });

describe.skipIf(!CONFIGURED)('Postgres experimental design', () => {
  beforeEach(async () => { await db.resetSchemaForTests(); });

  it('snapshots explicit object-bound biological replicates into a contrast', async () => {
    const { owner, viewer, project, object } = await seed();
    const treated = await design.createCondition(owner.id, project.id, { name: 'treated' });
    const control = await design.createCondition(owner.id, project.id, { name: 'control' });
    for (const [condition, prefix] of [[treated, 't'], [control, 'c']]) {
      for (let index = 1; index <= 3; index += 1) {
        const sample = await design.createSample(owner.id, project.id, {
          name: `${prefix}${index}`, conditionId: condition.id, donorCode: `d${index}`,
        });
        await design.bindSample(owner.id, project.id, object.id, {
          sampleId: sample.id, cellMetadataColumn: 'orig.ident', cellMetadataValue: `${prefix}${index}`,
        });
      }
    }
    const contrast = await design.createContrast(owner.id, project.id, {
      name: 'treated-v-control', analysisObjectId: object.id,
      numeratorConditionId: treated.id, denominatorConditionId: control.id,
      unitOfReplication: 'donor', paired: true,
    });
    expect(contrast.status).toBe('valid');
    expect(contrast.validation.counts).toEqual({
      numeratorSamples: 3, denominatorSamples: 3, numeratorUnits: 3, denominatorUnits: 3,
    });
    expect(contrast.modelFormula).toBe('~ donor + condition');
    await expect(design.createContrast(owner.id, project.id, {
      name: 'unsupported-adjustment', analysisObjectId: object.id,
      numeratorConditionId: treated.id, denominatorConditionId: control.id,
      unitOfReplication: 'sample', blockingFactor: 'batch', covariates: ['percent.mt'],
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CONDITION_MODEL' });
    expect(await design.listContrasts(viewer.id, project.id)).toHaveLength(1);
    await expect(design.createSample(viewer.id, project.id, {
      name: 'forbidden', conditionId: control.id,
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('removes unused conditions and samples but keeps what a saved comparison uses', async () => {
    const { owner, viewer, project, object } = await seed();
    const treated = await design.createCondition(owner.id, project.id, { name: 'treated' });
    const control = await design.createCondition(owner.id, project.id, { name: 'control' });
    const spare = await design.createCondition(owner.id, project.id, { name: 'spare' });
    const samples = [];
    for (const [condition, prefix] of [[treated, 't'], [control, 'c']]) {
      for (let index = 1; index <= 2; index += 1) {
        const sample = await design.createSample(owner.id, project.id, { name: `${prefix}${index}`, conditionId: condition.id });
        await design.bindSample(owner.id, project.id, object.id, {
          sampleId: sample.id, cellMetadataColumn: 'orig.ident', cellMetadataValue: `${prefix}${index}`,
        });
        samples.push(sample);
      }
    }
    const extra = await design.createSample(owner.id, project.id, { name: 'spare1', conditionId: spare.id });
    await design.bindSample(owner.id, project.id, object.id, {
      sampleId: extra.id, cellMetadataColumn: 'orig.ident', cellMetadataValue: 'spare1',
    });
    await design.createContrast(owner.id, project.id, {
      name: 'treated-v-control', analysisObjectId: object.id,
      numeratorConditionId: treated.id, denominatorConditionId: control.id, unitOfReplication: 'sample',
    });

    await expect(design.deleteSample(viewer.id, project.id, extra.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(design.deleteCondition(owner.id, project.id, spare.id)).rejects.toMatchObject({ code: 'EXPERIMENTAL_DESIGN_CONFLICT' });
    await expect(design.deleteSample(owner.id, project.id, samples[0].id)).rejects.toMatchObject({ code: 'EXPERIMENTAL_DESIGN_CONFLICT' });
    await design.deleteSample(owner.id, project.id, extra.id);
    expect((await design.listBindings(owner.id, project.id, object.id)).map((item) => item.sampleId)).not.toContain(extra.id);
    await design.deleteCondition(owner.id, project.id, spare.id);
    expect((await design.listConditions(owner.id, project.id)).map((item) => item.name)).toEqual(['control', 'treated']);
    await expect(design.deleteCondition(owner.id, project.id, treated.id)).rejects.toMatchObject({ code: 'EXPERIMENTAL_DESIGN_CONFLICT' });
    await expect(design.deleteSample(owner.id, project.id, 'sample_missing')).rejects.toMatchObject({ code: 'EXPERIMENTAL_DESIGN_NOT_FOUND' });
  });

  it('moves a comparison to a newer dataset only when its samples are linked there', async () => {
    const { owner, viewer, project, object } = await seed();
    const newer = await db.createProjectAnalysisObject(owner.id, project.id, { objectType: 'seurat', displayName: 'Reclustered' });
    const unlinked = await db.createProjectAnalysisObject(owner.id, project.id, { objectType: 'seurat', displayName: 'Other' });
    const treated = await design.createCondition(owner.id, project.id, { name: 'treated' });
    const control = await design.createCondition(owner.id, project.id, { name: 'control' });
    for (const [condition, prefix] of [[treated, 't'], [control, 'c']]) {
      for (let index = 1; index <= 2; index += 1) {
        const sample = await design.createSample(owner.id, project.id, { name: `${prefix}${index}`, conditionId: condition.id });
        for (const target of [object, newer]) {
          await design.bindSample(owner.id, project.id, target.id, {
            sampleId: sample.id, cellMetadataColumn: target === object ? 'orig.ident' : 'sample', cellMetadataValue: `${prefix}${index}`,
          });
        }
      }
    }
    const contrast = await design.createContrast(owner.id, project.id, {
      name: 'treated-v-control', analysisObjectId: object.id,
      numeratorConditionId: treated.id, denominatorConditionId: control.id,
    });
    await expect(design.moveContrast(owner.id, project.id, contrast.id, unlinked.id))
      .rejects.toMatchObject({ code: 'INVALID_EXPERIMENTAL_DESIGN' });
    await expect(design.moveContrast(viewer.id, project.id, contrast.id, newer.id))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    const moved = await design.moveContrast(owner.id, project.id, contrast.id, newer.id);
    expect(moved.analysisObjectId).toBe(newer.id);
    const { rows } = await db.query('SELECT DISTINCT cell_metadata_column FROM condition_contrast_samples WHERE contrast_id = $1', [contrast.id]);
    expect(rows).toEqual([{ cell_metadata_column: 'sample' }]);
  });

  it('resolves the same registered contrast for condition DE and workbench contrast jobs', async () => {
    const { owner, project, object } = await seed();
    const treated = await design.createCondition(owner.id, project.id, { name: 'treated' });
    const control = await design.createCondition(owner.id, project.id, { name: 'control' });
    for (const [condition, prefix] of [[treated, 't'], [control, 'c']]) {
      for (let index = 1; index <= 2; index += 1) {
        const sample = await design.createSample(owner.id, project.id, {
          name: `${prefix}${index}`, conditionId: condition.id, donorCode: `${prefix}d${index}`,
        });
        await design.bindSample(owner.id, project.id, object.id, {
          sampleId: sample.id, cellMetadataColumn: 'orig.ident', cellMetadataValue: `${prefix}${index}`,
        });
      }
    }
    const contrast = await design.createContrast(owner.id, project.id, {
      name: 'treated-v-control', analysisObjectId: object.id,
      numeratorConditionId: treated.id, denominatorConditionId: control.id, unitOfReplication: 'donor',
    });
    const resolve = async (parameters) => {
      const job = await db.createProjectJob(owner.id, project.id, {
        jobType: 'explore.summarize.v1', analysisObjectId: object.id, parameters,
      });
      const claim = await db.claimNextJob('worker_contrast_test', { leaseSeconds: 60 });
      expect(claim.id).toBe(job.id);
      try {
        return await db.getConditionComparisonInputsForJobByWorker(job.id, 'worker_contrast_test', claim.claimToken);
      } finally {
        await db.query("UPDATE jobs SET status = 'canceled' WHERE id = $1", [job.id]);
      }
    };
    const inputs = await resolve({ recipe: 'study_de', contrastId: contrast.id });
    expect(inputs.contrast).toMatchObject({ id: contrast.id, numeratorName: 'treated', denominatorName: 'control' });
    expect(inputs.samples).toHaveLength(4);
    expect(inputs.samples.filter((sample) => sample.condition === 'numerator')).toHaveLength(2);
    await expect(resolve({ recipe: 'study_qc' })).rejects.toMatchObject({ code: 'INVALID_JOB_TYPE' });
  });

  it('tests every condition at once with the first as reference', async () => {
    const { owner, project, object } = await seed();
    const conditions = [];
    for (const name of ['control', 'low', 'high']) {
      const condition = await design.createCondition(owner.id, project.id, { name });
      conditions.push(condition);
      for (let index = 1; index <= 2; index += 1) {
        const sample = await design.createSample(owner.id, project.id, { name: `${name}${index}`, conditionId: condition.id });
        await design.bindSample(owner.id, project.id, object.id, {
          sampleId: sample.id, cellMetadataColumn: 'orig.ident', cellMetadataValue: `${name}${index}`,
        });
      }
    }
    const [control, low, high] = conditions;
    const contrast = await design.createContrast(owner.id, project.id, {
      name: 'dose', analysisObjectId: object.id, testKind: 'overall',
      numeratorConditionId: low.id, denominatorConditionId: control.id,
      conditionIds: [low.id, high.id],
    });
    expect(contrast).toMatchObject({ testKind: 'overall', conditionIds: [control.id, low.id, high.id], status: 'warning' });
    expect(contrast.validation.counts.conditions).toHaveLength(3);
    await expect(design.createContrast(owner.id, project.id, {
      name: 'too-few', analysisObjectId: object.id, testKind: 'overall',
      numeratorConditionId: low.id, denominatorConditionId: control.id, conditionIds: [low.id],
    })).rejects.toMatchObject({ code: 'INVALID_EXPERIMENTAL_DESIGN' });

    const resolve = async (jobType, parameters) => {
      const job = await db.createProjectJob(owner.id, project.id, { jobType, analysisObjectId: object.id, parameters });
      const claim = await db.claimNextJob('worker_overall_test', { leaseSeconds: 60 });
      expect(claim.id).toBe(job.id);
      try {
        return await db.getConditionComparisonInputsForJobByWorker(job.id, 'worker_overall_test', claim.claimToken);
      } finally {
        await db.query("UPDATE jobs SET status = 'canceled' WHERE id = $1", [job.id]);
      }
    };
    const inputs = await resolve('condition.pseudobulk_de.v1', { contrastId: contrast.id });
    expect(inputs.contrast).toMatchObject({ testKind: 'overall', levelNames: ['control', 'low', 'high'] });
    expect(inputs.samples.map((sample) => sample.condition).sort()).toEqual(
      ['level_1', 'level_1', 'level_2', 'level_2', 'reference', 'reference']
    );
    await expect(resolve('explore.summarize.v1', { recipe: 'study_de', contrastId: contrast.id }))
      .rejects.toMatchObject({ code: 'INVALID_CONTRAST' });
  });

  it('pins a contrast by its design columns, not by every column of the tables', async () => {
    const { pinDesign } = require('./workflowTrust/design');
    const { owner, project, object } = await seed();
    const treated = await design.createCondition(owner.id, project.id, { name: 'treated' });
    const control = await design.createCondition(owner.id, project.id, { name: 'control' });
    for (const [condition, prefix] of [[treated, 't'], [control, 'c']]) {
      for (let index = 1; index <= 2; index += 1) {
        const sample = await design.createSample(owner.id, project.id, {
          name: `${prefix}${index}`, conditionId: condition.id, donorCode: `${prefix}d${index}`,
        });
        await design.bindSample(owner.id, project.id, object.id, {
          sampleId: sample.id, cellMetadataColumn: 'orig.ident', cellMetadataValue: `${prefix}${index}`,
        });
      }
    }
    const contrast = await design.createContrast(owner.id, project.id, {
      name: 'pinned', analysisObjectId: object.id,
      numeratorConditionId: treated.id, denominatorConditionId: control.id, unitOfReplication: 'donor',
    });
    const before = await pinDesign(db, project.id, object.id, contrast.id);
    // A schema change that adds a column must not change the design digest.
    await db.query("ALTER TABLE condition_contrasts ADD COLUMN IF NOT EXISTS reviewer_note TEXT DEFAULT 'later'");
    await db.query("ALTER TABLE biological_samples ADD COLUMN IF NOT EXISTS freezer_box TEXT DEFAULT 'A1'");
    expect((await pinDesign(db, project.id, object.id, contrast.id)).sha256).toBe(before.sha256);
    // Changing what the design says does.
    await db.query(
      'UPDATE condition_contrast_samples SET cell_metadata_value = $2 WHERE contrast_id = $1 AND cell_metadata_value = $3',
      [contrast.id, 't9', 't1']
    );
    expect((await pinDesign(db, project.id, object.id, contrast.id)).sha256).not.toBe(before.sha256);
  });

  it('enforces authenticated HTTP fields and project isolation', async () => {
    const { owner, project } = await seed();
    const server = await startServer();
    try {
      const session = await createUserWithToken({ email: 'http-owner@example.com' });
      const ownOrg = await db.createOrganizationForUser(session.user.id, { name: 'HTTP lab' });
      const ownProject = await db.createProjectForUser(session.user.id, { organizationId: ownOrg.id, name: 'HTTP design' });
      const created = await api(server, `/api/projects/${ownProject.id}/conditions`, {
        method: 'POST', token: session.token, body: { name: 'control' },
      });
      expect(created.status).toBe(201);
      expect(created.data.name).toBe('control');
      const injected = await api(server, `/api/projects/${ownProject.id}/conditions`, {
        method: 'POST', token: session.token, body: { name: 'treated', projectId: project.id },
      });
      expect(injected.status).toBe(400);
      const hidden = await api(server, `/api/projects/${project.id}/conditions`, { token: session.token });
      expect(hidden.status).toBe(404);
      expect(owner.id).toBeTruthy();
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });
});
