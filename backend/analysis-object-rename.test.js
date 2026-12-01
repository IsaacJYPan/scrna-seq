import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';

const config = require('./config');
const dbmod = require('./pgDatabase');
const { createOrganizationForUser, createProjectForUser, addProjectMemberByEmail, createProjectAnalysisObject, getProjectAnalysisObject } = dbmod;
const { startServer, createUserWithToken, api } = require('./_http-test-utils');

const CONFIGURED = config.hasPostgresConnection();

describe.skipIf(!CONFIGURED)('renaming a saved result', () => {
  let server;
  beforeAll(async () => { server = await startServer(); });
  afterAll(async () => { if (server) server.close(); await dbmod.close(); });
  beforeEach(async () => { await dbmod.resetSchemaForTests(); });

  async function seed() {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const viewer = await createUserWithToken({ email: 'viewer@example.com' });
    const org = await createOrganizationForUser(alice.user.id, { name: 'Lab' });
    const project = await createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    await addProjectMemberByEmail(project.id, 'viewer@example.com', 'viewer', 'owner');
    const object = await createProjectAnalysisObject(alice.user.id, project.id, {
      objectType: 'seurat', displayName: '16 samples · clusters', metadata: { note: 'kept' },
    });
    return { alice, viewer, project, object, path: `/api/projects/${project.id}/analysis-objects/${object.id}/name` };
  }

  it('lets a writer rename and keeps everything else', async () => {
    const { alice, project, object, path } = await seed();
    const res = await api(server, path, { method: 'PATCH', token: alice.token, body: { displayName: '  16 samples · RPCA  ' } });
    expect(res.status).toBe(200);
    expect(res.data.displayName).toBe('16 samples · RPCA');
    const stored = await getProjectAnalysisObject(alice.user.id, project.id, object.id);
    expect(stored.displayName).toBe('16 samples · RPCA');
    expect(stored.metadata.note).toBe('kept');
    expect(stored.objectType).toBe('seurat');
  });

  it('rejects empty, overlong or control-character names, viewers and other projects', async () => {
    const { alice, viewer, object, path } = await seed();
    for (const displayName of ['   ', 'x'.repeat(161), 'a\nb', 42]) {
      const res = await api(server, path, { method: 'PATCH', token: alice.token, body: { displayName } });
      expect(res.status, JSON.stringify(displayName)).toBe(400);
    }
    expect((await api(server, path, { method: 'PATCH', token: viewer.token, body: { displayName: 'mine' } })).status).toBe(403);
    const other = await createUserWithToken({ email: 'other@example.com' });
    const otherOrg = await createOrganizationForUser(other.user.id, { name: 'Other' });
    const otherProject = await createProjectForUser(other.user.id, { organizationId: otherOrg.id, name: 'Q' });
    const res = await api(server, `/api/projects/${otherProject.id}/analysis-objects/${object.id}/name`, { method: 'PATCH', token: other.token, body: { displayName: 'stolen' } });
    expect(res.status).toBe(404);
  });
});
