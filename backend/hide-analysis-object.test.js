import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const db = require('./pgDatabase');
const config = require('./config');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');

// A dataset that holds data cannot be deleted; it can be hidden from the
// project's lists with the versions made from it, and shown again.
describe.skipIf(!config.hasPostgresConnection())('hiding a dataset that holds data', () => {
  let server, owner, analyst, viewer, project;
  beforeAll(async () => { server = await startServer(); });
  beforeEach(async () => {
    await db.resetSchemaForTests();
    owner = await createUserWithToken({ email: 'hide-owner@example.test' });
    analyst = await createUserWithToken({ email: 'hide-analyst@example.test' });
    viewer = await createUserWithToken({ email: 'hide-viewer@example.test' });
    const org = await db.createOrganizationForUser(owner.user.id, { name: 'Lab' });
    project = await db.createProjectForUser(owner.user.id, { organizationId: org.id, name: 'Study' });
    await db.addProjectMember(project.id, analyst.user.id, 'analyst');
    await db.addProjectMember(project.id, viewer.user.id, 'viewer');
  });
  afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); await db.close(); });

  const create = (actor = owner, extra = {}) => db.createProjectAnalysisObject(actor.user.id, project.id, {
    objectType: 'seurat', displayName: 'PBMC', ...extra,
  });
  const setHidden = (obj, hidden, actor = owner) => api(server, `/api/projects/${project.id}/analysis-objects/${obj.id}/hidden`, {
    method: 'POST', token: actor.token, body: { hidden },
  });
  const listed = async (query = '') => (await api(server, `/api/projects/${project.id}/analysis-objects${query}`, { token: owner.token })).data.map((o) => o.id);

  it('hides a dataset and the versions made from it, then shows them again', async () => {
    const root = await create();
    const child = await create(owner, { parentObjectId: root.id });
    const other = await create();
    const res = await setHidden(root, true);
    expect(res.status).toBe(200);
    expect(res.data.affectedIds.sort()).toEqual([root.id, child.id].sort());
    expect(await listed()).toEqual([other.id]);
    expect((await listed('?includeHidden=true')).sort()).toEqual([root.id, child.id, other.id].sort());
    expect((await setHidden(root, false)).status).toBe(200);
    expect((await listed()).sort()).toEqual([root.id, child.id, other.id].sort());
  });

  it('deletes nothing', async () => {
    const root = await create();
    await setHidden(root, true);
    expect((await db.query('SELECT hidden_at FROM analysis_objects WHERE id=$1', [root.id])).rows[0].hidden_at).not.toBeNull();
  });

  it('lets the creator or a project owner hide it, not another analyst or a viewer', async () => {
    const mine = await create(analyst);
    const owners = await create(owner);
    expect((await setHidden(owners, true, analyst)).status).toBe(403);
    expect((await setHidden(mine, true, viewer)).status).toBe(403);
    expect((await setHidden(mine, true, analyst)).status).toBe(200);
    expect((await setHidden(mine, false, owner)).status).toBe(200);
  });

  it('needs a yes or no', async () => {
    const root = await create();
    expect((await setHidden(root, 'yes')).status).toBe(400);
  });
});
