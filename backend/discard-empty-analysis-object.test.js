import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const db = require('./pgDatabase');
const config = require('./config');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');

// A failed first load leaves a record with no data. Its creator may remove
// it; anything that holds data, results or history must stay.
describe.skipIf(!config.hasPostgresConnection())('discarding an empty dataset record', () => {
  let server, owner, analyst, viewer, project;
  beforeAll(async () => { server = await startServer(); });
  beforeEach(async () => {
    await db.resetSchemaForTests();
    owner = await createUserWithToken({ email: 'discard-owner@example.test' });
    analyst = await createUserWithToken({ email: 'discard-analyst@example.test' });
    viewer = await createUserWithToken({ email: 'discard-viewer@example.test' });
    const org = await db.createOrganizationForUser(owner.user.id, { name: 'Lab' });
    project = await db.createProjectForUser(owner.user.id, { organizationId: org.id, name: 'Study' });
    await db.addProjectMember(project.id, analyst.user.id, 'analyst');
    await db.addProjectMember(project.id, viewer.user.id, 'viewer');
  });
  afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); await db.close(); });

  const create = (actor = owner, extra = {}) => db.createProjectAnalysisObject(actor.user.id, project.id, {
    objectType: 'seurat', displayName: 'PBMC_3k_Tutorial', ...extra,
  });
  const discard = (obj, actor = owner) => api(server, `/api/projects/${project.id}/analysis-objects/${obj.id}/empty`, {
    method: 'DELETE', token: actor.token,
  });
  const exists = async (obj) => (await db.query('SELECT 1 FROM analysis_objects WHERE id=$1', [obj.id])).rows.length === 1;

  it('removes a record its creator just made', async () => {
    const obj = await create();
    const res = await discard(obj);
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ id: obj.id, discarded: true });
    expect(await exists(obj)).toBe(false);
  });

  it('keeps another member\'s record and refuses viewers', async () => {
    const obj = await create();
    expect((await discard(obj, analyst)).status).toBe(409);
    expect((await discard(obj, viewer)).status).toBe(403);
    expect(await exists(obj)).toBe(true);
  });

  it('keeps a record that holds saved data', async () => {
    const obj = await create();
    await db.query("UPDATE analysis_objects SET storage_uri='projects/x/checkpoint.rds' WHERE id=$1", [obj.id]);
    const res = await discard(obj);
    expect(res.status).toBe(409);
    expect(res.data.code).toBe('ANALYSIS_OBJECT_IN_USE');
    expect(await exists(obj)).toBe(true);
  });

  it('keeps a record that other results were made from', async () => {
    const parent = await create();
    await create(owner, { parentObjectId: parent.id });
    expect((await discard(parent)).status).toBe(409);
    expect(await exists(parent)).toBe(true);
  });

  const addJob = (obj, jobType, status) => db.query(
    `INSERT INTO jobs (id, owner_user_id, project_id, analysis_object_id, job_type, status)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['job_' + Math.random().toString(16).slice(2).padEnd(24, '0').slice(0, 24), owner.user.id, project.id, obj.id, jobType, status]
  );

  it('removes failed attempts to reopen a saved version it never had', async () => {
    const obj = await create();
    await addJob(obj, 'checkpoint.load.v1', 'failed');
    await addJob(obj, 'checkpoint.load.v1', 'failed');
    expect((await discard(obj)).status).toBe(200);
    expect(await exists(obj)).toBe(false);
    expect((await db.query('SELECT 1 FROM jobs WHERE analysis_object_id=$1', [obj.id])).rows).toHaveLength(0);
  });

  it('keeps a record that any other run used', async () => {
    const obj = await create();
    await addJob(obj, 'checkpoint.load.v1', 'failed');
    await addJob(obj, 'seurat.normalize.v1', 'completed');
    expect((await discard(obj)).status).toBe(409);
    expect(await exists(obj)).toBe(true);
    expect((await db.query('SELECT 1 FROM jobs WHERE analysis_object_id=$1', [obj.id])).rows).toHaveLength(2);
  });

  it('reports whether a saved version exists', async () => {
    const obj = await create();
    const listed = await api(server, `/api/projects/${project.id}/analysis-objects`, { token: owner.token });
    expect(listed.data.find(o => o.id === obj.id).hasSavedVersion).toBe(false);
  });

  it('returns 404 for a record in another project or a missing one', async () => {
    const obj = await create();
    await db.query('DELETE FROM analysis_objects WHERE id=$1', [obj.id]);
    expect((await discard(obj)).status).toBe(404);
  });
});
