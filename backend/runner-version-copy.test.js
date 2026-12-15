import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-copy-'));
const earlierHome = process.env.CAIRN_RUNNER_HOME;
process.env.CAIRN_RUNNER_HOME = home;
const runnerAgent = require('../runner/cairn-runner.cjs');
if (earlierHome === undefined) delete process.env.CAIRN_RUNNER_HOME;
else process.env.CAIRN_RUNNER_HOME = earlierHome;
const config = require('./config');
const dbmod = require('./pgDatabase');
const storage = require('./storage');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');
const { createRunnerIntegration, getRunnerStore } = require('./runners');
const { createRunnerStorageProvider } = require('./runners/remoteCompute');
const { silentLogger } = require('./_test-helpers');

const CONFIGURED = config.hasPostgresConnection();
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const matrix = crypto.randomBytes(3 * 1024 * 1024);
const version = (label) => Buffer.concat([Buffer.from(`labels:${label};`), matrix, Buffer.from(`end:${label}`)]);

describe.skipIf(!CONFIGURED)('saved versions copied from a connected computer', () => {
  let server; let local; let store; let alice; let bob; let project; let computer; let agent; let count;
  beforeAll(async () => { server = await startServer(); });
  afterAll(async () => { if (server) server.close(); await dbmod.close(); fs.rmSync(home, { recursive: true, force: true }); });

  beforeEach(async () => {
    await dbmod.resetSchemaForTests();
    count = 0;
    local = storage.createLocalStorageProvider({ root: config.storageRoot() });
    store = getRunnerStore(dbmod);
    alice = await createUserWithToken({ email: 'alice@example.com' });
    bob = await createUserWithToken({ email: 'bob@example.com' });
    const org = await dbmod.createOrganizationForUser(alice.user.id, { name: 'Lab' });
    project = await dbmod.createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    const pairing = await store.startPairing({ name: 'laptop', platform: 'test' });
    await store.approvePairing(alice.user.id, pairing.userCode);
    computer = await store.pollPairing(pairing.deviceCode);
    agent = startAgent();
    await vi.waitFor(async () => expect(await store.listActiveRunnerIds()).toContain(computer.runnerId));
  });
  afterEach(async () => {
    await agent.stop();
    fs.rmSync(path.join(local.root, 'projects', project.id), { recursive: true, force: true });
    fs.rmSync(path.join(home, 'storage'), { recursive: true, force: true });
  });

  // The runner's own task handling, without R.
  function startAgent(paired = computer, { before = null } = {}) {
    const link = { server: `http://127.0.0.1:${server.address().port}`, runnerToken: paired.runnerToken };
    const headers = { Authorization: `Bearer ${paired.runnerToken}` };
    const answers = [];
    let stopped = false;
    const loop = (async () => {
      while (!stopped) {
        const res = await api(server, '/api/runner/v1/tasks?wait=1', { headers });
        if (res.status !== 200) continue;
        const { task } = res.data;
        let result;
        try {
          if (before) await before(task);
          result = { ok: true, value: await runnerAgent.handleTask(link, null, task) };
        } catch (error) { result = { ok: false, error: { code: error.code, message: error.message } }; }
        answers.push({ kind: task.kind, ...result });
        await api(server, `/api/runner/v1/tasks/${task.id}/result`, { method: 'POST', headers, body: result });
      }
    })();
    return { answers, stop: async () => { stopped = true; await loop; } };
  }

  // A version R wrote on the computer, recorded as the job worker records it.
  async function saveOnComputer(bytes, { pack = true } = {}) {
    count += 1;
    const job = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    await dbmod.query('UPDATE jobs SET runner_id = $1 WHERE id = $2', [computer.runnerId, job.id]);
    const key = storage.projectStorageFileKey(project.id, 'checkpoints', job.id, 'checkpoint.rds');
    const file = runnerAgent.resolveKey(key, { create: true });
    fs.writeFileSync(file, bytes);
    if (pack) await createRunnerStorageProvider({ store, runnerId: computer.runnerId, localProvider: local }).packCheckpoint(key);
    const objectId = `ao_${String(count).padStart(24, '0')}`;
    await dbmod.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type) VALUES ($3, $1, $2, 'seurat_object')`, [alice.user.id, project.id, objectId]);
    await dbmod.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, result_analysis_object_id, created_by_user_id, artifact_type, storage_kind, storage_uri, size_bytes, checksum_sha256)
       VALUES ($1, $2, $3, $4, $5, 'checkpoint', 'local_internal', $6, $7, $8)`,
      [`art_${count}`, project.id, job.id, objectId, alice.user.id, key, bytes.length, sha(bytes)]);
    return { key, file, objectId, record: { sizeBytes: bytes.length, checksumSha256: sha(bytes) } };
  }
  const share = () => dbmod.query("INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'viewer')", [project.id, bob.user.id]);
  const integration = () => createRunnerIntegration({ db: dbmod, localProvider: local, computeMode: 'hybrid', logger: silentLogger() });
  const uploads = () => agent.answers.filter((answer) => answer.kind === 'storage.upload');

  it('keeps versions on the computer in shared pieces that still give the exact file', async () => {
    const saved = await saveOnComputer(version('a'));
    expect(fs.existsSync(saved.file)).toBe(false);
    expect(await runnerAgent.inspectFile(saved.key)).toMatchObject(saved.record);
    expect(runnerAgent.removeFile(saved.key)).toEqual({ removed: true });
    await expect(runnerAgent.inspectFile(saved.key)).rejects.toMatchObject({ code: 'STORAGE_OBJECT_MISSING' });
  });

  it('copies versions by itself once the project has another member, sending only what changed', async () => {
    const first = await saveOnComputer(version('a'));
    const runners = integration();
    await runners.copySharedVersions(computer.runnerId);
    expect(uploads()).toHaveLength(0); // nobody else in the project
    await expect(runners.checkObjectPlacement(alice.user.id, project.id, first.objectId)).resolves.toBeUndefined();

    await share();
    await integration().copySharedVersions(computer.runnerId);
    expect(await local.inspect(first.key, first.record)).toMatchObject(first.record);

    const second = await saveOnComputer(version('b'));
    const later = integration();
    await expect(later.checkObjectPlacement(bob.user.id, project.id, second.objectId))
      .rejects.toMatchObject({ code: 'DATA_ON_OTHER_COMPUTER', message: expect.stringContaining('copied to the server while that computer is online') });
    await later.copySharedVersions(computer.runnerId);
    const [one, two] = uploads().map((answer) => answer.value.sentBytes);
    expect(one).toBeGreaterThan(matrix.length * 0.9);
    expect(two).toBeLessThan(one * 0.7);
    const opened = await local.openVerifiedRead(second.key, second.record);
    expect(fs.readFileSync(opened.path).equals(version('b'))).toBe(true);
    await opened.handle.close();
    await expect(later.checkObjectPlacement(bob.user.id, project.id, second.objectId)).resolves.toBeUndefined();

    // Nothing is sent twice.
    await integration().copySharedVersions(computer.runnerId);
    expect(uploads()).toHaveLength(2);
  });

  it('copies a version to the owner’s other computer through the server, without keeping it there', async () => {
    const saved = await saveOnComputer(version('a'));
    const pairing = await store.startPairing({ name: 'desktop', platform: 'test' });
    await store.approvePairing(alice.user.id, pairing.userCode);
    const desktop = await store.pollPairing(pairing.deviceCode);
    await dbmod.query('UPDATE users SET default_runner_id = $1 WHERE id = $2', [desktop.runnerId, alice.user.id]);
    // Both agents share this process's storage, so the desktop starts without the version.
    const other = startAgent(desktop, { before: (task) => { if (task.kind === 'storage.fetch') runnerAgent.removeFile(task.payload.key); } });
    try {
      await vi.waitFor(async () => expect(await store.listActiveRunnerIds()).toContain(desktop.runnerId));
      const runners = integration();
      await expect(runners.checkObjectPlacement(alice.user.id, project.id, saved.objectId))
        .rejects.toMatchObject({ code: 'DATA_ON_OTHER_COMPUTER', copyToComputer: { name: 'desktop' } });
      await expect(runners.startCopyToComputer(bob.user.id, project.id, saved.objectId)).rejects.toMatchObject({ code: 'RUNNER_REQUIRED' });

      const started = await runners.startCopyToComputer(alice.user.id, project.id, saved.objectId);
      expect(started.computerTransfer).toMatchObject({ state: 'copying', to: { name: 'desktop' } });
      await runners.awaitCheckpointTransfers();
      const placement = await runners.describeCheckpointPlacement(project.id, saved.objectId, alice.user.id);
      expect(placement).toMatchObject({ location: 'computer', copies: [{ name: 'desktop' }], computerTransfer: { state: 'done' } });
      expect(other.answers.find((answer) => answer.kind === 'storage.fetch')).toMatchObject({ ok: true, value: saved.record });
      expect(await runnerAgent.inspectFile(saved.key)).toMatchObject(saved.record);
      // Single-member project: the relay copy is gone from the server again.
      expect(local.sizeOf(saved.key)).toBeNull();
      await expect(runners.checkObjectPlacement(alice.user.id, project.id, saved.objectId)).resolves.toBeUndefined();
      // Asking again does nothing more.
      await runners.startCopyToComputer(alice.user.id, project.id, saved.objectId);
      expect(other.answers.filter((answer) => answer.kind === 'storage.fetch')).toHaveLength(1);
    } finally {
      await other.stop();
    }
  });

  it('does not copy once the computer’s owner has left the project', async () => {
    await saveOnComputer(version('a'));
    await share();
    await dbmod.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [project.id, alice.user.id]);
    await integration().copySharedVersions(computer.runnerId);
    expect(uploads()).toHaveLength(0);
  });

  it('packs a large version kept as one whole file on the computer and copies it by itself', async () => {
    const whole = await saveOnComputer(Buffer.concat([matrix, matrix, matrix]), { pack: false });
    await share();
    const runners = integration();
    await runners.copySharedVersions(computer.runnerId);
    await runners.awaitCheckpointTransfers();
    expect(await local.inspect(whole.key, whole.record)).toMatchObject(whole.record);
    expect(fs.existsSync(whole.file)).toBe(false);
    expect(fs.existsSync(`${whole.file}.pieces.json`)).toBe(true);
    await expect(runners.checkObjectPlacement(bob.user.id, project.id, whole.objectId)).resolves.toBeUndefined();
  });

  it('accepts only the pieces of the requested version, and continues an interrupted copy', async () => {
    const saved = await saveOnComputer(version('a'));
    await agent.stop();
    const headers = { Authorization: `Bearer ${computer.runnerToken}` };
    const base = `http://127.0.0.1:${server.address().port}/api/runner/v1/files/pieces`;
    const taskId = await store.enqueueTask(computer.runnerId, 'storage.upload', { key: saved.key, maxBytes: 1, pieces: true, ...saved.record }, { timeoutMs: 60000 });
    const url = `${base}?taskId=${taskId}&key=${encodeURIComponent(saved.key)}`;
    const list = JSON.parse(fs.readFileSync(`${saved.file}.pieces.json`, 'utf8'));
    const post = (target, body) => fetch(target, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const frame = (hash, bytes) => { const head = Buffer.alloc(36); head.write(hash, 0, 'hex'); head.writeUInt32BE(bytes.length, 32); return Buffer.concat([head, bytes]); };
    const put = (body) => fetch(url, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body });
    const piece = (hash) => fs.readFileSync(path.join(path.dirname(path.dirname(saved.file)), 'pieces', `${hash}.gz`));

    expect((await post(url, list)).status).toBe(404); // not handed to the runner yet
    await store.claimTask(computer.runnerId);
    expect((await post(`${base}?taskId=${taskId}&key=${encodeURIComponent(saved.key.replace('checkpoint.rds', 'other.rds'))}`, list)).status).toBe(404);
    expect((await put(frame(list.pieces[0][0], piece(list.pieces[0][0])))).status).toBe(409); // list first
    expect((await post(url, { ...list, checksumSha256: 'a'.repeat(64) })).status).toBe(409);
    expect((await post(url, { ...list, pieces: [['../../x', 5]] })).status).toBe(409);

    const { missing } = await (await post(url, list)).json();
    expect(missing).toHaveLength(list.pieces.length);
    expect((await put(frame('b'.repeat(64), Buffer.from('x')))).status).toBe(400);
    expect((await put(frame(missing[0], piece(missing[1])))).status).toBe(409); // wrong bytes
    expect((await put(frame(missing[0], piece(missing[0])).subarray(0, 40))).status).toBe(400);
    expect((await put(frame(missing[0], piece(missing[0])))).status).toBe(204);
    expect(local.sizeOf(saved.key)).toBeNull();
    await expect(local.finishPieceCopy(saved.key, saved.record)).rejects.toMatchObject({ code: 'STORAGE_OBJECT_MISSING' });
    expect((await (await post(url, list)).json()).missing).toEqual(missing.slice(1));
  });
});
