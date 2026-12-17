import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';

const config = require('./config');
const db = require('./pgDatabase');
const storage = require('./storage');
const {
  createOrganizationForUser, createProjectForUser,
  createDatasetForProject
} = db;
const { startServer, createUserWithToken, api } = require('./_http-test-utils');
const { seedProject, addMember } = require('./_test-helpers');

const CONFIGURED = config.hasPostgresConnection();

let server;

beforeAll(async () => { if (!CONFIGURED) return; server = await startServer(); });
afterAll(async () => { if (!CONFIGURED) return; if (server) await new Promise((resolve) => server.close(resolve)); await db.close(); });

beforeEach(async () => { if (!CONFIGURED) return; await db.resetSchemaForTests(); });

async function users() {
  const alice = await createUserWithToken({ email: 'alice@example.com', displayName: 'Alice' }); // owner
  const bob = await createUserWithToken({ email: 'bob@example.com', displayName: 'Bob' });
  const carol = await createUserWithToken({ email: 'carol@example.com', displayName: 'Carol' });
  const dave = await createUserWithToken({ email: 'dave@example.com', displayName: 'Dave' }); // non-member
  return { alice, bob, carol, dave };
}

// Seed an org + project owned by `ownerUserId`. The owner is seeded as project
// 'owner'. Returns the project.
const validBody = (over = {}) => ({ fileType: 'seurat_rds', ...over });

// ── 1. Authentication ──────────────────────────────────────────────────────
describe.skipIf(!CONFIGURED)('datasets API — authentication', () => {
  it('rejects unauthenticated access on every dataset route', async () => {
    const routes = [
      ['GET', '/api/projects/proj_x/datasets'],
      ['POST', '/api/projects/proj_x/datasets'],
      ['GET', '/api/projects/proj_x/datasets/ds_abc'],
      ['PATCH', '/api/projects/proj_x/datasets/ds_abc'],
      ['DELETE', '/api/projects/proj_x/datasets/ds_abc']
    ];
    for (const [method, path] of routes) {
      const res = await api(server, path, { method, body: method === 'GET' ? undefined : {} });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});

// ── 2–4. Create authorization by role ───────────────────────────────────────
describe.skipIf(!CONFIGURED)('datasets API — create authorization', () => {
  it('lets owner/admin/analyst create a dataset (201)', async () => {
    const { alice, bob, carol } = await users();
    const proj = await seedProject(alice.user.id);
    await addMember(proj.id, 'bob@example.com', 'admin');
    await addMember(proj.id, 'carol@example.com', 'analyst');

    for (const actor of [alice, bob, carol]) {
      const res = await api(server, `/api/projects/${proj.id}/datasets`, {
        method: 'POST', token: actor.token, body: validBody()
      });
      expect(res.status, actor.user.email).toBe(201);
    }
  });

  it('forbids a viewer from creating a dataset (403)', async () => {
    const { alice, bob } = await users();
    const proj = await seedProject(alice.user.id);
    await addMember(proj.id, 'bob@example.com', 'viewer');

    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: bob.token, body: validBody()
    });
    expect(res.status).toBe(403);
  });

  it('returns 404 (no existence leak) when a non-member creates in a project', async () => {
    const { alice, dave } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: dave.token, body: validBody()
    });
    expect(res.status).toBe(404);
  });
});

// ── 5–6. Read authorization ─────────────────────────────────────────────────
describe.skipIf(!CONFIGURED)('datasets API — read authorization', () => {
  it('lets any project member (incl. viewer) list/read dataset metadata', async () => {
    const { alice, bob } = await users();
    const proj = await seedProject(alice.user.id);
    await addMember(proj.id, 'bob@example.com', 'viewer');
    const created = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    const dsId = created.data.id;

    const list = await api(server, `/api/projects/${proj.id}/datasets`, { token: bob.token });
    expect(list.status).toBe(200);
    expect(list.data).toHaveLength(1);

    const read = await api(server, `/api/projects/${proj.id}/datasets/${dsId}`, { token: bob.token });
    expect(read.status).toBe(200);
    expect(read.data.id).toBe(dsId);
  });

  it('returns 404 when a non-member lists/reads', async () => {
    const { alice, dave } = await users();
    const proj = await seedProject(alice.user.id);
    const created = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    expect((await api(server, `/api/projects/${proj.id}/datasets`, { token: dave.token })).status).toBe(404);
    expect((await api(server, `/api/projects/${proj.id}/datasets/${created.data.id}`, { token: dave.token })).status).toBe(404);
  });
});

// ── 7–9. Server-controlled identity & rejected fields ───────────────────────
describe.skipIf(!CONFIGURED)('datasets API — server-controlled identity', () => {
  it('generates a ds_ id and never exposes the internal storage key', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    expect(res.status).toBe(201);
    expect(res.data.id).toMatch(/^ds_[0-9a-f]+$/);
    expect(res.data.projectId).toBe(proj.id);
    expect(res.data.ownerUserId).toBe(alice.user.id);
    expect(res.data.uploadStatus).toBe('pending');
    expect(res.data.validationStatus).toBe('pending');
    expect(res.data).not.toHaveProperty('internalStorageKey');
  });

  it('rejects a client-provided id (400)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody({ id: 'ds_clientchosen' })
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/server-controlled|server-assigned/i);
  });

  it('rejects client-provided owner/user/project/path/storage fields (400)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const fields = [
      'projectId', 'project_id', 'ownerUserId', 'owner_user_id',
      'createdByUserId', 'created_by_user_id', 'userId', 'user_id',
      'internalStorageKey', 'internal_storage_key', 'storageUri', 'storage_uri',
      'sha256', 'fileSizeBytes', 'file_size_bytes',
      'path', 'filePath', 'file_path', 'storagePath', 'storage_path'
    ];
    for (const field of fields) {
      const res = await api(server, `/api/projects/${proj.id}/datasets`, {
        method: 'POST', token: alice.token, body: validBody({ [field]: 'x' })
      });
      expect(res.status, `field ${field}`).toBe(400);
    }
  });
});

// ── 10–12. Enum validation ──────────────────────────────────────────────────
describe.skipIf(!CONFIGURED)('datasets API — enum validation', () => {
  it('rejects an invalid file_type (400)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: { fileType: 'exe' }
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/file_type/i);
  });

  it('rejects client-controlled upload status (400)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody({ uploadStatus: 'done' })
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/uploadStatus.*server-controlled/i);
  });

  it('rejects client-controlled validation status (400)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody({ validationStatus: 'great' })
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/validationStatus.*server-controlled/i);
  });
});

// ── 13–15. Dataset resolution & malformed ids ───────────────────────────────
describe.skipIf(!CONFIGURED)('datasets API — resolution', () => {
  it('returns 404 for an unknown (well-formed) dataset id', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets/ds_deadbeefdeadbeefdeadbeef`, { token: alice.token });
    expect(res.status).toBe(404);
  });

  it('returns 404 for a dataset that belongs to another project', async () => {
    const { alice } = await users();
    const projA = await seedProject(alice.user.id);
    const orgB = await createOrganizationForUser(alice.user.id, { name: 'Org B' });
    const projB = await createProjectForUser(alice.user.id, { organizationId: orgB.id, name: 'Project B' });
    const inB = await api(server, `/api/projects/${projB.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    // Even though Alice owns both projects, the dataset is scoped to projB and
    // must not be readable through projA's path.
    const res = await api(server, `/api/projects/${projA.id}/datasets/${inB.data.id}`, { token: alice.token });
    expect(res.status).toBe(404);
  });

  it('returns 400 for a malformed dataset id', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    for (const bad of ['not-an-id', 'ao_abc', 'ds_NOTHEX', 'ds_']) {
      const res = await api(server, `/api/projects/${proj.id}/datasets/${bad}`, { token: alice.token });
      expect(res.status, bad).toBe(400);
    }
  });
});

// ── 21. List filtering is project-scoped ────────────────────────────────────
describe.skipIf(!CONFIGURED)('datasets API — list filtering', () => {
  it('filters within the project and cannot leak cross-project rows', async () => {
    const { alice } = await users();
    const projA = await seedProject(alice.user.id);
    const orgB = await createOrganizationForUser(alice.user.id, { name: 'Org B' });
    const projB = await createProjectForUser(alice.user.id, { organizationId: orgB.id, name: 'Project B' });

    await api(server, `/api/projects/${projA.id}/datasets`, { method: 'POST', token: alice.token, body: validBody({ fileType: 'seurat_rds' }) });
    await api(server, `/api/projects/${projA.id}/datasets`, { method: 'POST', token: alice.token, body: validBody({ fileType: 'h5ad' }) });
    await api(server, `/api/projects/${projB.id}/datasets`, { method: 'POST', token: alice.token, body: validBody({ fileType: 'seurat_rds' }) });

    const all = await api(server, `/api/projects/${projA.id}/datasets`, { token: alice.token });
    expect(all.data).toHaveLength(2); // only projA's rows

    const filtered = await api(server, `/api/projects/${projA.id}/datasets?fileType=seurat_rds`, { token: alice.token });
    expect(filtered.data).toHaveLength(1);
    expect(filtered.data[0].fileType).toBe('seurat_rds');
    expect(filtered.data.every(d => d.projectId === projA.id)).toBe(true);

    const rejected = await api(server, `/api/projects/${projA.id}/datasets?uploadStatus=bogus`, { token: alice.token });
    expect(rejected.status).toBe(400);
  });
});

// ── 22. A pending/failed upload cannot be represented as valid ───────────────
describe.skipIf(!CONFIGURED)('datasets API — upload/validation status integrity', () => {
  it('refuses all client-supplied upload and validation states (400)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token,
      body: validBody({ uploadStatus: 'pending', validationStatus: 'valid' })
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/server-controlled/i);
  });

  it('a freshly registered dataset is pending/pending (not valid)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    expect(res.data.uploadStatus).toBe('pending');
    expect(res.data.validationStatus).not.toBe('valid');
  });

  it('PATCH refuses to set validation status (400)', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const created = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    const res = await api(server, `/api/projects/${proj.id}/datasets/${created.data.id}`, {
      method: 'PATCH', token: alice.token, body: { validationStatus: 'valid' }
    });
    expect(res.status).toBe(400);
  });

  it('PATCH never lets a project writer assert that validation passed', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const created = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    const res = await api(server, `/api/projects/${proj.id}/datasets/${created.data.id}`, {
      method: 'PATCH', token: alice.token, body: { uploadStatus: 'uploaded', validationStatus: 'valid' }
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/server-controlled/i);
  });

  it('records a completed validation result only through the internal dataset contract', async () => {
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const dataset = await db.createDatasetForProject(alice.user.id, proj.id, {
      fileType: 'visium_zip', originalFilename: 'sample.zip',
    });
    await expect(db.setDatasetValidationResult(proj.id, dataset.id, 'valid'))
      .rejects.toThrow(/stored dataset/i);
    await db.markDatasetUploaded(proj.id, dataset.id, {
      internalStorageKey: `projects/${proj.id}/datasets/${dataset.id}/sample.zip`,
      sha256: 'a'.repeat(64), fileSizeBytes: 128,
    });
    const validated = await db.setDatasetValidationResult(proj.id, dataset.id, 'valid');
    expect(validated.validationStatus).toBe('valid');
    expect(validated.validationErrors).toBeNull();
  });

  it('forbids a viewer from updating a dataset (403)', async () => {
    const { alice, bob } = await users();
    const proj = await seedProject(alice.user.id);
    await addMember(proj.id, 'bob@example.com', 'viewer');
    const created = await api(server, `/api/projects/${proj.id}/datasets`, {
      method: 'POST', token: alice.token, body: validBody()
    });
    const res = await api(server, `/api/projects/${proj.id}/datasets/${created.data.id}`, {
      method: 'PATCH', token: bob.token, body: { metadata: { note: 'hi' } }
    });
    expect(res.status).toBe(403);
  });
});

// ── Multipart upload: server-chosen storage, sha256/size recorded ───────────
describe.skipIf(!CONFIGURED)('datasets API — file upload', () => {
  async function uploadFile(projectId, token, { content, filename, fileType }) {
    const { port } = server.address();
    const form = new FormData();
    form.append('file', new Blob([content]), filename);
    if (fileType) form.append('fileType', fileType);
    const res = await fetch(`http://127.0.0.1:${port}/api/projects/${projectId}/datasets`, {
      method: 'POST',
      headers: {
        Cookie: `${config.sessionCookieName()}=${encodeURIComponent(token)}`,
        Origin: 'http://localhost:5173',
      },
      body: form
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  it('stores an uploaded file under a server-chosen key and records sha256 + size', async () => {
    const crypto = require('crypto');
    const { alice } = await users();
    const proj = await seedProject(alice.user.id);
    const content = 'gene,cell1,cell2\nGAPDH,1,2\n';
    const expectedSha = crypto.createHash('sha256').update(Buffer.from(content)).digest('hex');

    const res = await uploadFile(proj.id, alice.token, {
      content, filename: 'counts.csv', fileType: 'count_matrix_csv'
    });
    expect(res.status).toBe(201);
    expect(res.data.uploadStatus).toBe('uploaded');
    expect(res.data.sha256).toBe(expectedSha);
    expect(res.data.fileSizeBytes).toBe(Buffer.byteLength(content));
    expect(res.data.originalFilename).toBe('counts.csv');
    // The client never learns (or chooses) the server storage key.
    expect(res.data).not.toHaveProperty('internalStorageKey');

    const internal = await db.getDatasetForProject(alice.user.id, proj.id, res.data.id);
    expect(storage.isProjectStorageKey(internal.internalStorageKey, {
      projectId: proj.id,
      kind: 'datasets',
    })).toBe(true);
    const provider = storage.createLocalStorageProvider();
    await expect(provider.inspect(internal.internalStorageKey, {
      checksumSha256: expectedSha,
      sizeBytes: Buffer.byteLength(content),
    })).resolves.toEqual(expect.objectContaining({ key: internal.internalStorageKey }));
  });

  it('forbids a viewer from uploading a dataset file (403)', async () => {
    const { alice, bob } = await users();
    const proj = await seedProject(alice.user.id);
    await addMember(proj.id, 'bob@example.com', 'viewer');
    const res = await uploadFile(proj.id, bob.token, {
      // Unsupported extension proves authorization runs before Multer's file
      // parser/filter. A late role check would return 400 after consuming input.
      content: 'x', filename: 'must-not-be-staged.exe', fileType: 'count_matrix_csv'
    });
    expect(res.status).toBe(403);
  });

  it('rejects a nonmember before multipart parsing without revealing the project', async () => {
    const { alice, bob } = await users();
    const proj = await seedProject(alice.user.id);
    const res = await uploadFile(proj.id, bob.token, {
      content: 'x', filename: 'must-not-be-staged.exe', fileType: 'count_matrix_csv'
    });
    expect(res.status).toBe(404);
  });

  it('holds each person to the input-file allowance across projects, and counts only stored uploads', async () => {
    const { alice, bob } = await users();
    const first = await seedProject(alice.user.id);
    const second = await seedProject(alice.user.id);
    await addMember(second.id, 'bob@example.com', 'analyst');
    const csv = (n) => 'g,c\n' + 'A,1\n'.repeat(n); // 4 + 4n bytes
    const previous = process.env.DATASET_QUOTA_BYTES_PER_USER;
    process.env.DATASET_QUOTA_BYTES_PER_USER = '100';
    try {
      const add = (project, actor, n) => uploadFile(project.id, actor.token, { content: csv(n), filename: 'counts.csv', fileType: 'count_matrix_csv' });
      expect((await add(first, alice, 15)).status).toBe(201); // 64 bytes
      const over = await add(second, alice, 9); // 40 more: 104 > 100, in another project
      expect(over.status).toBe(413);
      expect(over.data.code).toBe('DATASET_QUOTA_EXCEEDED');
      expect(over.data.error).toMatch(/storage allowance/);
      // A refused file leaves no record behind and does not use up the allowance.
      expect((await db.listDatasetsForProject(alice.user.id, second.id)).length).toBe(0);
      expect(await db.serverDatasetBytesForUser(alice.user.id)).toBe(64);
      expect((await add(second, alice, 8)).status).toBe(201); // exactly 100
      // The allowance is per person: Bob starts with his own.
      expect((await add(second, bob, 15)).status).toBe(201);
      // Without a configured allowance nothing is refused.
      delete process.env.DATASET_QUOTA_BYTES_PER_USER;
      expect((await add(first, alice, 50)).status).toBe(201);
    } finally {
      if (previous === undefined) delete process.env.DATASET_QUOTA_BYTES_PER_USER;
      else process.env.DATASET_QUOTA_BYTES_PER_USER = previous;
    }
  });
});

// ── 16–20. datasetId verification on analysis objects & jobs ────────────────
describe.skipIf(!CONFIGURED)('datasets — datasetId verification on analysis objects & jobs', () => {
  // Helper: create a dataset in a project the given user can write to.
  async function datasetFor(ownerUserId) {
    const project = await seedProject(ownerUserId);
    const dataset = await createDatasetForProject(ownerUserId, project.id, { fileType: 'seurat_rds' });
    return { project, dataset };
  }

  it('dataset-backed analysis object creation requires the project route', async () => {
    const { alice } = await users();
    const { project, dataset } = await datasetFor(alice.user.id);
    const legacy = await api(server, '/api/analysis-objects', {
      method: 'POST', token: alice.token, body: { objectType: 'seurat', datasetId: dataset.id }
    });
    expect(legacy.status).toBe(404);

    const scoped = await api(server, `/api/projects/${project.id}/analysis-objects`, {
      method: 'POST', token: alice.token, body: { objectType: 'seurat', datasetId: dataset.id }
    });
    expect(scoped.status).toBe(201);
    expect(scoped.data.datasetId).toBe(dataset.id);
  });

  it('analysis object creation fails (404) with an inaccessible datasetId', async () => {
    const { alice, bob } = await users();
    const { dataset: bobDs } = await datasetFor(bob.user.id);
    const res = await api(server, '/api/analysis-objects', {
      method: 'POST', token: alice.token, body: { objectType: 'seurat', datasetId: bobDs.id }
    });
    expect(res.status).toBe(404);
  });

  it('dataset-backed job creation requires the project route', async () => {
    const { alice } = await users();
    const { project, dataset } = await datasetFor(alice.user.id);
    const legacy = await api(server, '/api/jobs', {
      method: 'POST', token: alice.token, body: { jobType: 'normalize', datasetId: dataset.id }
    });
    expect(legacy.status).toBe(404);

    const scoped = await api(server, `/api/projects/${project.id}/jobs`, {
      method: 'POST', token: alice.token, body: { jobType: 'normalize', datasetId: dataset.id }
    });
    expect(scoped.status).toBe(201);
    expect(scoped.data.datasetId).toBe(dataset.id);
  });

  it('job creation fails (404) with an inaccessible datasetId', async () => {
    const { alice, bob } = await users();
    const { dataset: bobDs } = await datasetFor(bob.user.id);
    const res = await api(server, '/api/jobs', {
      method: 'POST', token: alice.token, body: { jobType: 'normalize', datasetId: bobDs.id }
    });
    expect(res.status).toBe(404);
  });

  it('a viewer cannot create an analysis object or job using the dataset (403)', async () => {
    const { alice, bob } = await users();
    const proj = await seedProject(alice.user.id);
    await addMember(proj.id, 'bob@example.com', 'viewer');
    const ds = await createDatasetForProject(alice.user.id, proj.id, { fileType: 'seurat_rds' });

    const ao = await api(server, `/api/projects/${proj.id}/analysis-objects`, {
      method: 'POST', token: bob.token, body: { objectType: 'seurat', datasetId: ds.id }
    });
    expect(ao.status).toBe(403);

    const job = await api(server, `/api/projects/${proj.id}/jobs`, {
      method: 'POST', token: bob.token, body: { jobType: 'normalize', datasetId: ds.id }
    });
    expect(job.status).toBe(403);
  });

  it('a malformed datasetId on analysis object/job creation returns 400', async () => {
    const { alice } = await users();
    const ao = await api(server, '/api/analysis-objects', {
      method: 'POST', token: alice.token, body: { objectType: 'seurat', datasetId: 'bad-id' }
    });
    expect(ao.status).toBe(400);
    const job = await api(server, '/api/jobs', {
      method: 'POST', token: alice.token, body: { jobType: 'normalize', datasetId: 'bad-id' }
    });
    expect(job.status).toBe(400);
  });
});

// ── Removing an uploaded file ───────────────────────────────────────────────
describe.skipIf(!CONFIGURED)('datasets API — removing a file', () => {
  const fs = require('fs');
  const path = require('path');
  async function upload(token, projectId, name = 'pbmc.h5ad') {
    const form = new FormData();
    form.append('fileType', 'h5ad');
    form.append('file', new Blob(['not really an object']), name);
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/projects/${projectId}/datasets`, {
      method: 'POST', body: form,
      headers: { Cookie: `${config.sessionCookieName()}=${encodeURIComponent(token)}`, Origin: 'http://localhost:5173' },
    });
    expect(res.status).toBe(201);
    return res.json();
  }
  const listed = async (token, projectId) => (await api(server, `/api/projects/${projectId}/datasets`, { token })).data.map((d) => d.id);
  const remove = (token, projectId, id) => api(server, `/api/projects/${projectId}/datasets/${id}`, { method: 'DELETE', token });
  const record = async (id, projectId) => (await db.query('SELECT internal_storage_key AS "internalStorageKey" FROM datasets WHERE id = $1 AND project_id = $2', [id, projectId])).rows[0];
  const storedFile = async (projectId, id) => {
    const row = await record(id, projectId);
    return path.join(config.storageRoot(), row.internalStorageKey);
  };

  it('deletes a file nothing has used, with its stored copy', async () => {
    const { alice } = await users();
    const project = await seedProject(alice.user.id);
    const dataset = await upload(alice.token, project.id);
    const file = await storedFile(project.id, dataset.id);
    expect(fs.existsSync(file)).toBe(true);
    const res = await remove(alice.token, project.id, dataset.id);
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ id: dataset.id, deleted: true });
    expect(fs.existsSync(file)).toBe(false);
    expect(await record(dataset.id, project.id)).toBeUndefined();
    expect((await remove(alice.token, project.id, dataset.id)).status).toBe(404);
  });

  it('keeps a file an analysis used, and only takes it off the list', async () => {
    const { alice } = await users();
    const project = await seedProject(alice.user.id);
    const direct = await upload(alice.token, project.id, 'one.h5ad');
    const inSheet = await upload(alice.token, project.id, 'two.h5ad');
    await db.query(`INSERT INTO jobs (id, owner_user_id, project_id, dataset_id, job_type, status, parameters_json)
      VALUES ('job_a', $1, $2, $3, 'seurat.pipeline.v1', 'failed', '{}'), ('job_b', $1, $2, NULL, 'seurat.pipeline.v1', 'completed', $4)`,
    [alice.user.id, project.id, direct.id, JSON.stringify({ samples: [{ datasetId: inSheet.id }] })]);
    for (const dataset of [direct, inSheet]) {
      const file = await storedFile(project.id, dataset.id);
      const res = await remove(alice.token, project.id, dataset.id);
      expect(res.data).toEqual({ id: dataset.id, deleted: false });
      expect(fs.existsSync(file)).toBe(true);
      expect(await record(dataset.id, project.id)).toBeDefined();
    }
    expect(await listed(alice.token, project.id)).toEqual([]);
  });

  it('lets the uploader or a manager remove a file, and nobody else', async () => {
    const { alice, bob, carol, dave } = await users();
    const project = await seedProject(alice.user.id);
    const other = await seedProject(dave.user.id);
    await addMember(project.id, 'bob@example.com', 'analyst');
    await addMember(project.id, 'carol@example.com', 'viewer');
    const alices = await upload(alice.token, project.id);
    const bobs = await upload(bob.token, project.id);
    expect((await remove(bob.token, project.id, alices.id)).status).toBe(403);
    expect((await remove(carol.token, project.id, alices.id)).status).toBe(403);
    expect((await remove(dave.token, project.id, alices.id)).status).toBe(404);
    // A file is never reached through another project's address.
    expect((await remove(dave.token, other.id, alices.id)).status).toBe(404);
    expect((await listed(alice.token, project.id)).sort()).toEqual([alices.id, bobs.id].sort());
    expect((await remove(bob.token, project.id, bobs.id)).status).toBe(200);
  });

  it('does not remove a file that is still being added', async () => {
    const { alice } = await users();
    const project = await seedProject(alice.user.id);
    const dataset = await createDatasetForProject(alice.user.id, project.id, { fileType: 'h5ad', originalFilename: 'big.h5ad' });
    const res = await remove(alice.token, project.id, dataset.id);
    expect(res.status).toBe(409);
    expect(res.data.error).toMatch(/still being added/);
  });
});
