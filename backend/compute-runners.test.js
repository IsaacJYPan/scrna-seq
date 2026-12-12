import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('./config');
const dbmod = require('./pgDatabase');
const storage = require('./storage');
const { startServer, createUserWithToken, api } = require('./_http-test-utils');
const { getRunnerStore } = require('./runners');
const { createRunnerRCaller, createRunnerStorageProvider } = require('./runners/remoteCompute');
const { createRunnerDispatcher } = require('./runners/runnerDispatcher');
const { createJobWorker } = require('./jobWorker');
const { silentLogger } = require('./_test-helpers');

const CONFIGURED = config.hasPostgresConnection();

function runnerHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

async function pairRunner(server, user, name = 'Lab workstation') {
  const start = await api(server, '/api/runner/v1/pair/start', { method: 'POST', body: { name, platform: 'linux-x64' } });
  expect(start.status).toBe(201);
  expect(start.data.userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const pending = await api(server, '/api/runner/v1/pair/poll', { method: 'POST', body: { deviceCode: start.data.deviceCode } });
  expect(pending.data.status).toBe('pending');
  const approved = await api(server, '/api/runners/pair', {
    method: 'POST', token: user.token, body: { code: start.data.userCode.toLowerCase().replace('-', ' ') },
  });
  expect(approved.status).toBe(201);
  const collected = await api(server, '/api/runner/v1/pair/poll', { method: 'POST', body: { deviceCode: start.data.deviceCode } });
  expect(collected.data.status).toBe('approved');
  return { ...collected.data, deviceCode: start.data.deviceCode, runner: approved.data.runner };
}

// Stands in for the runner agent: answers queued tasks over the runner API.
function fakeRunner(server, token, respond) {
  let stopped = false;
  const handled = [];
  const loop = (async () => {
    while (!stopped) {
      const res = await api(server, '/api/runner/v1/tasks?wait=1', { headers: runnerHeaders(token) });
      if (res.status !== 200) continue;
      const { task } = res.data;
      handled.push(task);
      let result;
      try { result = { ok: true, value: await respond(task) }; } catch (error) { result = { ok: false, error: { code: error.code, message: error.message } }; }
      await api(server, `/api/runner/v1/tasks/${task.id}/result`, { method: 'POST', headers: runnerHeaders(token), body: result });
    }
  })();
  return { handled, stop: async () => { stopped = true; await loop; } };
}

describe.skipIf(!CONFIGURED)('compute runners', () => {
  let server;
  beforeAll(async () => { server = await startServer(); });
  afterAll(async () => { if (server) server.close(); await dbmod.close(); });
  beforeEach(async () => { await dbmod.resetSchemaForTests(); });

  it('pairs with a device code, hands out credentials once and becomes the default', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const paired = await pairRunner(server, alice);
    expect(paired.runnerToken).toMatch(/^trr_/);
    expect(paired.rApiToken).toMatch(/^[0-9a-f]{64}$/);

    const again = await api(server, '/api/runner/v1/pair/poll', { method: 'POST', body: { deviceCode: paired.deviceCode } });
    expect(again.status).toBe(400);

    const who = await api(server, '/api/runner/v1/whoami', { headers: runnerHeaders(paired.runnerToken) });
    expect(who.status).toBe(200);
    expect(who.data.name).toBe('Lab workstation');
    // Checking who it is does not count as running; asking for work does.
    expect((await api(server, '/api/runners', { token: alice.token })).data.runners[0].online).toBe(false);
    await api(server, '/api/runner/v1/tasks', { headers: runnerHeaders(paired.runnerToken) });

    const list = await api(server, '/api/runners', { token: alice.token });
    expect(list.data.runners).toHaveLength(1);
    expect(list.data.runners[0]).toMatchObject({ isDefault: true, online: true, platform: 'linux-x64' });
    expect(JSON.stringify(list.data)).not.toContain(paired.runnerToken);
    expect(JSON.stringify(list.data)).not.toContain(paired.rApiToken);

    const stored = await dbmod.query('SELECT token_hash FROM compute_runners');
    expect(stored.rows[0].token_hash).not.toContain(paired.runnerToken);
    const pairing = await dbmod.query('SELECT pending_secret FROM compute_runner_pairings');
    expect(pairing.rows[0].pending_secret).toBeNull();
  });

  it('rejects wrong codes, other users’ runners and revoked tokens', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const bob = await createUserWithToken({ email: 'bob@example.com' });
    expect((await api(server, '/api/runners/pair', { method: 'POST', token: alice.token, body: { code: 'ZZZZ-ZZZZ' } })).status).toBe(400);
    const paired = await pairRunner(server, alice);
    expect((await api(server, `/api/runners/${paired.runnerId}`, { method: 'DELETE', token: bob.token })).status).toBe(404);
    expect((await api(server, '/api/runners/default', { method: 'PUT', token: bob.token, body: { runnerId: paired.runnerId } })).status).toBe(404);
    expect((await api(server, `/api/runners/${paired.runnerId}`, { method: 'DELETE', token: alice.token })).status).toBe(204);
    expect((await api(server, '/api/runner/v1/whoami', { headers: runnerHeaders(paired.runnerToken) })).status).toBe(401);
    expect((await api(server, '/api/runner/v1/tasks', { headers: runnerHeaders('trr_nope') })).status).toBe(401);
    const user = await dbmod.query('SELECT default_runner_id FROM users WHERE id = $1', [alice.user.id]);
    expect(user.rows[0].default_runner_id).toBeNull();
  });

  it('ends the runs on a computer when it is disconnected, and no others', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const onServer = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    const paired = await pairRunner(server, alice);
    const running = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    const waiting = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    const finished = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    await dbmod.query(`UPDATE jobs SET status = 'running', worker_id = 'w1', claim_token = 'c1', lease_expires_at = now() + interval '5 minutes' WHERE id = $1`, [running.id]);
    await dbmod.query(`UPDATE jobs SET status = 'completed' WHERE id = $1`, [finished.id]);
    expect((await api(server, `/api/runners/${paired.runnerId}`, { method: 'DELETE', token: alice.token })).status).toBe(204);
    for (const { id } of [running, waiting]) {
      const job = await dbmod.getJobForUser(id, alice.user.id);
      expect(job).toMatchObject({ status: 'failed', error: { code: 'RUNNER_DISCONNECTED', message: expect.stringMatching(/was disconnected/) } });
      expect(job.logs.at(-1).message).toMatch(/was disconnected/);
    }
    const claim = await dbmod.query('SELECT claim_token, lease_expires_at FROM jobs WHERE id = $1', [running.id]);
    expect(claim.rows[0]).toEqual({ claim_token: null, lease_expires_at: null });
    expect((await dbmod.getJobForUser(onServer.id, alice.user.id)).status).toBe('queued');
    expect((await dbmod.getJobForUser(finished.id, alice.user.id)).status).toBe('completed');
  });

  // Connects a computer that shows the key it keeps. Goes to the store directly,
  // since the API allows only a few new codes a minute from one address.
  async function connectWithKey(user, computerKey, { typedName } = {}) {
    const store = getRunnerStore(dbmod);
    const start = await store.startPairing({ name: 'host-1', platform: 'linux-x64', computerKey });
    const runner = await store.approvePairing(user.user.id, start.userCode, { name: typedName });
    return { ...(await store.pollPairing(start.deviceCode)), runner };
  }

  it('gives a computer connected again its earlier record, with new credentials', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const key = 'a'.repeat(64);
    const first = await connectWithKey(alice, key, { typedName: 'Lab workstation' });
    expect(first.runner).toMatchObject({ name: 'Lab workstation', reconnected: false });
    expect((await api(server, `/api/runners/${first.runnerId}`, { method: 'DELETE', token: alice.token })).status).toBe(204);

    const second = await connectWithKey(alice, key);
    expect(second.runnerId).toBe(first.runnerId);
    expect(second.reconnected).toBe(true);
    expect(second.runner).toMatchObject({ name: 'Lab workstation', reconnected: true, isDefault: true, online: false });
    expect(second.runnerToken).not.toBe(first.runnerToken);
    expect(second.rApiToken).not.toBe(first.rApiToken);
    expect((await api(server, '/api/runner/v1/whoami', { headers: runnerHeaders(first.runnerToken) })).status).toBe(401);
    expect((await api(server, '/api/runner/v1/whoami', { headers: runnerHeaders(second.runnerToken) })).status).toBe(200);
    const list = await api(server, '/api/runners', { token: alice.token });
    expect(list.data.runners).toHaveLength(1);
    expect(JSON.stringify(list.data)).not.toContain(key);
    const stored = await dbmod.query('SELECT computer_key_hash FROM compute_runners');
    expect(stored.rows[0].computer_key_hash).not.toContain(key);
  });

  it('never hands a computer’s record to another account, another key or a malformed key', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const bob = await createUserWithToken({ email: 'bob@example.com' });
    const key = 'b'.repeat(64);
    const hers = await connectWithKey(alice, key);
    const his = await connectWithKey(bob, key);
    expect(his.runnerId).not.toBe(hers.runnerId);
    expect(his.reconnected).toBe(false);
    // Bob connecting the same machine leaves Alice's connection as it was.
    expect((await api(server, '/api/runner/v1/whoami', { headers: runnerHeaders(hers.runnerToken) })).status).toBe(200);
    for (const other of ['c'.repeat(64), undefined, 'short', { $ne: null }, 'B'.repeat(64)]) {
      const next = await connectWithKey(alice, other);
      expect(next.reconnected).toBe(false);
      expect(next.runnerId).not.toBe(hers.runnerId);
    }
  });

  it('remembers the key of a computer connected before computers had one', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const key = 'd'.repeat(64);
    const old = await pairRunner(server, alice);
    const tell = (token, computerKey) => api(server, '/api/runner/v1/computer-key', { method: 'POST', headers: runnerHeaders(token), body: { computerKey } });
    expect((await tell('trr_nope', key)).status).toBe(401);
    expect((await tell(old.runnerToken, key)).status).toBe(204);
    // Once set it cannot be replaced.
    await tell(old.runnerToken, 'e'.repeat(64));
    expect((await connectWithKey(alice, key)).runnerId).toBe(old.runnerId);
  });

  it('starts a new job loop for a computer connected again, instead of using the earlier connection', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const key = 'f'.repeat(64);
    const store = getRunnerStore(dbmod);
    const gates = [];
    const stopped = [];
    const dispatcher = createRunnerDispatcher({
      store, db: dbmod, localProvider: storage.createLocalStorageProvider({ root: os.tmpdir() }), logger: silentLogger(),
      createWorker: ({ claimGate }) => { const n = gates.push(claimGate) - 1; return { start() {}, stop: async () => { stopped.push(n); } }; },
    });
    const first = await connectWithKey(alice, key);
    await api(server, '/api/runner/v1/tasks', { headers: runnerHeaders(first.runnerToken) });
    await dispatcher.scan();
    const second = await connectWithKey(alice, key);
    await api(server, '/api/runner/v1/tasks', { headers: runnerHeaders(second.runnerToken) });
    await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    expect(await gates[0]()).toEqual({ ready: false, reason: 'RUNNER_RECONNECTED' });
    await dispatcher.scan();
    expect(gates).toHaveLength(2);
    expect(stopped).toEqual([0]);
    await dispatcher.stop();
  });

  it('relays allowlisted R requests and verifies receipts with the runner’s R token', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const paired = await pairRunner(server, alice);
    const store = getRunnerStore(dbmod);
    const runner = fakeRunner(server, paired.runnerToken, async (task) => {
      expect(task.kind).toBe('r.http');
      return { status: 200, bodyText: JSON.stringify({ status: 'ok', seen: task.payload.headers['X-Object-ID'] || null }) };
    });
    try {
      const callR = createRunnerRCaller({ store, runnerId: paired.runnerId, rApiToken: paired.rApiToken });
      const reply = await callR({ method: 'GET', path: '/health', timeoutMs: 5000, objectStateKey: 'user-1:obj-a' });
      expect(reply).toEqual({ status: 200, body: { status: 'ok', seen: 'user-1:obj-a' } });
      await expect(callR({ method: 'POST', path: '/eval', timeoutMs: 5000 })).rejects.toMatchObject({ code: 'R_BRIDGE_TARGET_REJECTED' });
      expect(typeof callR.verifyCompletionReceipt).toBe('function');
    } finally {
      await runner.stop();
    }
    expect(runner.handled.map((task) => task.payload.headers['X-API-Token'])).toEqual([undefined]);
  });

  it('reports a runner that never answers as an R timeout', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const paired = await pairRunner(server, alice);
    const store = getRunnerStore(dbmod);
    const callR = createRunnerRCaller({ store, runnerId: paired.runnerId, rApiToken: paired.rApiToken });
    const originalAwait = store.awaitTaskResult;
    store.awaitTaskResult = (taskId) => originalAwait(taskId, 1200);
    try {
      await expect(callR({ method: 'GET', path: '/health', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'R_TIMEOUT' });
    } finally {
      store.awaitTaskResult = originalAwait;
    }
    const tasks = await dbmod.query('SELECT status FROM compute_runner_tasks');
    expect(tasks.rows.map((row) => row.status)).toEqual(['expired']);
  });

  it('assigns new jobs to the creator’s runner and only that runner’s loop claims them', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const bob = await createUserWithToken({ email: 'bob@example.com' });
    const paired = await pairRunner(server, alice);
    const aliceJob = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    const bobJob = await dbmod.createJob(bob.user.id, { jobType: 'r.runtime.check' });
    const rows = await dbmod.query('SELECT id, runner_id FROM jobs ORDER BY created_at');
    expect(Object.fromEntries(rows.rows.map((row) => [row.id, row.runner_id]))).toEqual({
      [aliceJob.id]: paired.runnerId, [bobJob.id]: null,
    });

    const local = await dbmod.claimNextJob('worker_local', { leaseSeconds: 30 });
    expect(local.id).toBe(bobJob.id);
    expect(await dbmod.claimNextJob('worker_local_2', { leaseSeconds: 30 })).toBeNull();
    const remote = await dbmod.claimNextJob('worker_runner', { leaseSeconds: 30, runnerId: paired.runnerId });
    expect(remote.id).toBe(aliceJob.id);
  });

  it('runs a job end to end through the dispatcher and the runner', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const paired = await pairRunner(server, alice);
    const job = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    const store = getRunnerStore(dbmod);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-dispatch-'));
    const runner = fakeRunner(server, paired.runnerToken, async () => ({
      status: 200, bodyText: JSON.stringify({ status: 'ok', runtime_session_id: 'session-1', r_version: '4.5.1' }),
    }));
    const created = [];
    const dispatcher = createRunnerDispatcher({
      db: dbmod, store, localProvider: storage.createLocalStorageProvider({ root }), logger: silentLogger(),
      createWorker: (options) => { const worker = createJobWorker(options); created.push(worker); return { ...worker, start() {} }; },
    });
    try {
      // A runner counts as online once it has asked for work.
      await api(server, '/api/runner/v1/tasks', { headers: runnerHeaders(paired.runnerToken) });
      await dispatcher.scan();
      expect(dispatcher.activeRunnerIds()).toEqual([paired.runnerId]);
      expect((await created[0].runOnce()).status).toBe('completed');
      const done = await dbmod.query('SELECT status, runner_id FROM jobs WHERE id = $1', [job.id]);
      expect(done.rows[0]).toEqual({ status: 'completed', runner_id: paired.runnerId });
      expect(runner.handled.every((task) => task.payload.path === '/health')).toBe(true);
    } finally {
      await runner.stop();
      await dispatcher.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads R-written files from the runner and serves server inputs only to project members', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const bob = await createUserWithToken({ email: 'bob@example.com' });
    const paired = await pairRunner(server, alice);
    const bobRunner = await pairRunner(server, bob, 'Bob laptop');
    const org = await dbmod.createOrganizationForUser(alice.user.id, { name: 'Lab' });
    const project = await dbmod.createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    const key = storage.projectStorageFileKey(project.id, 'datasets', 'ds_1', 'counts.csv');
    const serverRoot = config.storageRoot();
    const absolute = storage.createLocalStorageProvider({ root: serverRoot }).prepareWrite(key);
    fs.writeFileSync(absolute, 'gene,cell\n');
    try {
      const ok = await fetch(`http://127.0.0.1:${server.address().port}/api/runner/v1/files?key=${encodeURIComponent(key)}`,
        { headers: runnerHeaders(paired.runnerToken) });
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe('gene,cell\n');
      const denied = await api(server, `/api/runner/v1/files?key=${encodeURIComponent(key)}`, { headers: runnerHeaders(bobRunner.runnerToken) });
      expect(denied.status).toBe(404);
    } finally {
      fs.rmSync(absolute, { force: true });
    }

    const store = getRunnerStore(dbmod);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-storage-'));
    const provider = createRunnerStorageProvider({ store, runnerId: paired.runnerId, localProvider: storage.createLocalStorageProvider({ root }), timeoutMs: 5000 });
    const checkpoint = storage.projectStorageFileKey(project.id, 'checkpoints', 'job_1', 'object.rds');
    const runner = fakeRunner(server, paired.runnerToken, async (task) => {
      if (task.kind === 'storage.inspect') return { key: task.payload.key, sizeBytes: 3, checksumSha256: 'a'.repeat(64) };
      if (task.kind === 'storage.remove') return { removed: true };
      throw Object.assign(new Error('nope'), { code: 'UNSUPPORTED_TASK' });
    });
    try {
      expect(await provider.inspect(checkpoint, { sizeBytes: 3 })).toEqual({ key: checkpoint, sizeBytes: 3, checksumSha256: 'a'.repeat(64) });
      await expect(provider.inspect(checkpoint, { sizeBytes: 4 })).rejects.toMatchObject({ code: 'STORAGE_SIZE_MISMATCH' });
      expect(await provider.remove(checkpoint)).toBe(true);
    } finally {
      await runner.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('copies a result file back from the runner only when the server asked for it', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const paired = await pairRunner(server, alice);
    const org = await dbmod.createOrganizationForUser(alice.user.id, { name: 'Lab' });
    const project = await dbmod.createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    const key = storage.projectStorageFileKey(project.id, 'artifacts', 'art_1', 'markers.csv');
    const bytes = Buffer.from('gene,avg_log2FC\nIFIT1,3.2\n');
    const checksum = require('crypto').createHash('sha256').update(bytes).digest('hex');
    const local = storage.createLocalStorageProvider({ root: config.storageRoot() });
    const base = `http://127.0.0.1:${server.address().port}/api/runner/v1/files/upload`;
    const put = (taskId, k, body) => fetch(`${base}?taskId=${encodeURIComponent(taskId)}&key=${encodeURIComponent(k)}`, {
      method: 'PUT', headers: { ...runnerHeaders(paired.runnerToken), 'Content-Type': 'application/octet-stream' }, body,
    });
    const store = getRunnerStore(dbmod);
    const provider = createRunnerStorageProvider({ store, runnerId: paired.runnerId, localProvider: local, timeoutMs: 5000 });
    const statuses = {};
    const runner = fakeRunner(server, paired.runnerToken, async (task) => {
      if (task.kind === 'storage.inspect') return { key: task.payload.key, sizeBytes: bytes.length, checksumSha256: checksum };
      if (task.kind === 'storage.upload') {
        statuses.otherKey = (await put(task.id, `${key}.other`, bytes)).status;
        statuses.tooLarge = (await put(task.id, key, Buffer.alloc(task.payload.maxBytes + 1))).status;
        statuses.ok = (await put(task.id, key, bytes)).status;
        return { key, sizeBytes: bytes.length, checksumSha256: checksum };
      }
      throw Object.assign(new Error('nope'), { code: 'UNSUPPORTED_TASK' });
    });
    try {
      expect((await put('task_unrequested', key, bytes)).status).toBe(404);
      expect(await provider.inspect(key, { sizeBytes: bytes.length, checksumSha256: checksum }))
        .toMatchObject({ key, sizeBytes: bytes.length, checksumSha256: checksum });
      expect(statuses).toEqual({ otherKey: 404, tooLarge: 413, ok: 204 });
      expect(fs.readFileSync(local.resolveKey(key))).toEqual(bytes);
    } finally {
      await runner.stop();
      fs.rmSync(local.resolveKey(key), { force: true });
    }
  });

  it('copies a saved version from the computer that wrote it to the server, after which any computer can open it', async () => {
    const { createRunnerIntegration } = require('./runners');
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const bob = await createUserWithToken({ email: 'bob@example.com' });
    const laptop = await pairRunner(server, alice, 'dana-laptop');
    const org = await dbmod.createOrganizationForUser(alice.user.id, { name: 'Lab' });
    const project = await dbmod.createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    const producing = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    await dbmod.query('UPDATE jobs SET runner_id = $1 WHERE id = $2', [laptop.runnerId, producing.id]);
    const key = storage.projectStorageFileKey(project.id, 'checkpoints', producing.id, 'state.rds');
    const bytes = Buffer.from('serialized seurat object');
    const checksum = require('crypto').createHash('sha256').update(bytes).digest('hex');
    await dbmod.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type) VALUES ('ao_0a1b2c3d4e5f60718293a4b5', $1, $2, 'seurat_object')`, [alice.user.id, project.id]);
    await dbmod.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, result_analysis_object_id, created_by_user_id, artifact_type, storage_kind, storage_uri, size_bytes, checksum_sha256)
       VALUES ('art_moved', $1, $2, 'ao_0a1b2c3d4e5f60718293a4b5', $3, 'checkpoint', 'local_internal', $4, $5, $6)`,
      [project.id, producing.id, alice.user.id, key, bytes.length, checksum]);
    const local = storage.createLocalStorageProvider({ root: config.storageRoot() });
    const integration = createRunnerIntegration({ db: dbmod, localProvider: local, computeMode: 'hybrid', logger: silentLogger() });
    const store = getRunnerStore(dbmod);
    const desk = await pairRunner(server, alice, 'vm');
    await store.setDefaultRunner(alice.user.id, desk.runnerId);

    expect(await integration.describeCheckpointPlacement(project.id, 'ao_0a1b2c3d4e5f60718293a4b5', alice.user.id)).toMatchObject({
      location: 'computer', computer: { name: 'dana-laptop', connected: true, yours: true }, sizeBytes: bytes.length, transfer: null,
    });
    await expect(integration.checkObjectPlacement(alice.user.id, project.id, 'ao_0a1b2c3d4e5f60718293a4b5'))
      .rejects.toMatchObject({ code: 'DATA_ON_OTHER_COMPUTER', canCopyToServer: true });
    // Only the owner of the computer holding it may copy it.
    await expect(integration.startCheckpointTransfer(bob.user.id, project.id, 'ao_0a1b2c3d4e5f60718293a4b5')).rejects.toMatchObject({ status: 403 });

    const base = `http://127.0.0.1:${server.address().port}/api/runner/v1/files/upload`;
    const runner = fakeRunner(server, laptop.runnerToken, async (task) => {
      if (task.kind !== 'storage.upload') throw Object.assign(new Error('nope'), { code: 'UNSUPPORTED_TASK' });
      expect(task.payload).toMatchObject({ key, maxBytes: expect.any(Number) });
      const put = await fetch(`${base}?taskId=${encodeURIComponent(task.id)}&key=${encodeURIComponent(key)}`, {
        method: 'PUT', headers: { ...runnerHeaders(laptop.runnerToken), 'Content-Type': 'application/octet-stream' }, body: bytes,
      });
      expect(put.status).toBe(204);
      return { key, sizeBytes: bytes.length, checksumSha256: checksum };
    });
    try {
      await vi.waitFor(async () => expect(await store.listActiveRunnerIds()).toContain(laptop.runnerId));
      expect(await integration.startCheckpointTransfer(alice.user.id, project.id, 'ao_0a1b2c3d4e5f60718293a4b5'))
        .toMatchObject({ location: 'computer', transfer: { state: 'copying' } });
      await integration.awaitCheckpointTransfers();
      expect(fs.readFileSync(local.resolveKey(key))).toEqual(bytes);
      expect(await integration.describeCheckpointPlacement(project.id, 'ao_0a1b2c3d4e5f60718293a4b5', alice.user.id))
        .toMatchObject({ location: 'server', transfer: { state: 'done' } });
      // Now the default computer (or anyone allowed) can open it.
      await expect(integration.checkObjectPlacement(alice.user.id, project.id, 'ao_0a1b2c3d4e5f60718293a4b5')).resolves.toBeUndefined();

      // Over HTTP: members read placement; the copy is a no-op once on the server.
      const read = await api(server, `/api/projects/${project.id}/analysis-objects/ao_0a1b2c3d4e5f60718293a4b5/placement`, { token: alice.token });
      expect(read.status).toBe(200);
      expect(read.data.location).toBe('server');
      const outsider = await api(server, `/api/projects/${project.id}/analysis-objects/ao_0a1b2c3d4e5f60718293a4b5/placement`, { token: bob.token });
      expect(outsider.status).toBe(404);
    } finally {
      await runner.stop();
      fs.rmSync(local.resolveKey(key), { force: true });
    }
  });

  it('discards a copy of a saved version that does not match its record', async () => {
    const { createRunnerIntegration } = require('./runners');
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const laptop = await pairRunner(server, alice, 'dana-laptop');
    const org = await dbmod.createOrganizationForUser(alice.user.id, { name: 'Lab' });
    const project = await dbmod.createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    const producing = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    await dbmod.query('UPDATE jobs SET runner_id = $1 WHERE id = $2', [laptop.runnerId, producing.id]);
    const key = storage.projectStorageFileKey(project.id, 'checkpoints', producing.id, 'state.rds');
    await dbmod.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type) VALUES ('ao_bad', $1, $2, 'seurat_object')`, [alice.user.id, project.id]);
    await dbmod.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, result_analysis_object_id, created_by_user_id, artifact_type, storage_kind, storage_uri, size_bytes, checksum_sha256)
       VALUES ('art_bad', $1, $2, 'ao_bad', $3, 'checkpoint', 'local_internal', $4, 5, $5)`,
      [project.id, producing.id, alice.user.id, key, 'a'.repeat(64)]);
    const local = storage.createLocalStorageProvider({ root: config.storageRoot() });
    const integration = createRunnerIntegration({ db: dbmod, localProvider: local, computeMode: 'hybrid', logger: silentLogger() });
    const base = `http://127.0.0.1:${server.address().port}/api/runner/v1/files/upload`;
    const runner = fakeRunner(server, laptop.runnerToken, async (task) => {
      await fetch(`${base}?taskId=${encodeURIComponent(task.id)}&key=${encodeURIComponent(key)}`, {
        method: 'PUT', headers: { ...runnerHeaders(laptop.runnerToken), 'Content-Type': 'application/octet-stream' }, body: Buffer.from('other'),
      });
      return { key, sizeBytes: 5 };
    });
    try {
      await vi.waitFor(async () => expect(await getRunnerStore(dbmod).listActiveRunnerIds()).toContain(laptop.runnerId));
      await integration.startCheckpointTransfer(alice.user.id, project.id, 'ao_bad');
      await integration.awaitCheckpointTransfers();
      expect(fs.existsSync(local.resolveKey(key))).toBe(false);
      expect(await integration.describeCheckpointPlacement(project.id, 'ao_bad', alice.user.id))
        .toMatchObject({ location: 'computer', transfer: { state: 'failed', error: expect.stringContaining('did not finish') } });
    } finally {
      await runner.stop();
      fs.rmSync(local.resolveKey(key), { force: true });
    }
  });

  it('adds an input file from a folder shared on the person\'s computer and keeps jobs on that computer', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const laptop = await pairRunner(server, alice, 'dana-laptop');
    const org = await dbmod.createOrganizationForUser(alice.user.id, { name: 'Lab' });
    const project = await dbmod.createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    const checksum = 'b'.repeat(64);
    const seen = [];
    const runner = fakeRunner(server, laptop.runnerToken, async (task) => {
      seen.push(task);
      if (task.kind === 'imports.list') {
        return { folders: [{ id: 0, name: 'sequencing' }], files: [{ folderId: 0, relativePath: 'run1/sample.h5', name: 'sample.h5', sizeBytes: 8, modifiedAt: '2026-01-01T00:00:00.000Z' }] };
      }
      if (task.kind === 'imports.copy') {
        if (task.payload.relativePath !== 'run1/sample.h5') throw Object.assign(new Error('File not found in the shared folder.'), { code: 'IMPORT_NOT_FOUND' });
        return { key: task.payload.key, sizeBytes: 8, checksumSha256: checksum, name: 'sample.h5' };
      }
      throw Object.assign(new Error('nope'), { code: 'UNSUPPORTED_TASK' });
    });
    try {
      await vi.waitFor(async () => expect(await getRunnerStore(dbmod).listActiveRunnerIds()).toContain(laptop.runnerId));
      const listed = await api(server, `/api/projects/${project.id}/computer-files?extensions=.h5`, { token: alice.token });
      expect(listed.status).toBe(200);
      expect(listed.data).toMatchObject({ computer: { name: 'dana-laptop' }, files: [{ folderName: 'sequencing', relativePath: 'run1/sample.h5', sizeBytes: 8 }] });
      expect(seen[0].payload).toEqual({ extensions: ['.h5'] });

      const missing = await api(server, `/api/projects/${project.id}/datasets/from-computer`, {
        method: 'POST', token: alice.token, body: { folderId: 0, folderName: 'sequencing', relativePath: '../etc/passwd.h5', fileType: 'tenx_h5' },
      });
      expect(missing.status).toBe(409);
      expect(missing.data.code).toBe('IMPORT_NOT_FOUND');

      const added = await api(server, `/api/projects/${project.id}/datasets/from-computer`, {
        method: 'POST', token: alice.token, body: { folderId: 0, folderName: 'sequencing', relativePath: 'run1/sample.h5', fileType: 'tenx_h5' },
      });
      expect(added.status).toBe(201);
      expect(added.data).toMatchObject({ originalFilename: 'sample.h5', uploadStatus: 'uploaded', sha256: checksum, fileSizeBytes: 8, storedOnRunnerId: laptop.runnerId });
      expect(added.data.internalStorageKey).toBeUndefined();
      const copyTask = seen.find((task) => task.kind === 'imports.copy' && task.payload.relativePath === 'run1/sample.h5');
      expect(copyTask.payload.key).toMatch(new RegExp(`^projects/${project.id}/datasets/${added.data.id}/sample\\.h5$`));

      // Jobs reading it run on that computer; another default computer is refused.
      const { createRunnerIntegration } = require('./runners');
      const integration = createRunnerIntegration({ db: dbmod, computeMode: 'hybrid', logger: silentLogger() });
      await expect(integration.checkDatasetPlacement(alice.user.id, project.id, [added.data.id])).resolves.toBeUndefined();
      await expect(integration.checkDatasetPlacement(alice.user.id, project.id, [added.data.id], { executionTarget: 'slurm' }))
        .rejects.toMatchObject({ code: 'DATA_ON_OTHER_COMPUTER' });
      const desk = await pairRunner(server, alice, 'vm');
      await getRunnerStore(dbmod).setDefaultRunner(alice.user.id, desk.runnerId);
      await expect(integration.checkDatasetPlacement(alice.user.id, project.id, [added.data.id, 'ds_other']))
        .rejects.toMatchObject({ code: 'DATA_ON_OTHER_COMPUTER', message: expect.stringContaining('"dana-laptop"') });
    } finally {
      await runner.stop();
    }
  });

  it('checks a Visium or Visium HD ZIP added from a computer through bounded reads of the file there', async () => {
    const { makeStoredZip } = require('./_testZip');
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const laptop = await pairRunner(server, alice, 'dana-laptop');
    const org = await dbmod.createOrganizationForUser(alice.user.id, { name: 'Lab' });
    const project = await dbmod.createProjectForUser(alice.user.id, { organizationId: org.id, name: 'P' });
    const bundles = {
      'good.zip': makeStoredZip(['outs/filtered_feature_bc_matrix.h5', 'outs/spatial/tissue_positions.csv',
        'outs/spatial/scalefactors_json.json', 'outs/spatial/tissue_lowres_image.png']),
      'partial.zip': makeStoredZip(['outs/filtered_feature_bc_matrix.h5', 'outs/spatial/tissue_positions.csv']),
      'hd.zip': makeStoredZip(['binned_outputs/square_008um/filtered_feature_bc_matrix.h5',
        'binned_outputs/square_008um/spatial/tissue_positions.parquet', 'binned_outputs/square_008um/spatial/scalefactors_json.json',
        'binned_outputs/square_008um/spatial/tissue_lowres_image.png']),
    };
    const kept = new Map();
    const reads = [];
    const runner = fakeRunner(server, laptop.runnerToken, async (task) => {
      if (task.kind === 'imports.copy') {
        const bytes = bundles[task.payload.relativePath];
        kept.set(task.payload.key, bytes);
        return { key: task.payload.key, sizeBytes: bytes.length, checksumSha256: 'c'.repeat(64), name: task.payload.relativePath };
      }
      if (task.kind === 'storage.readRange') {
        reads.push(task.payload);
        const bytes = kept.get(task.payload.key);
        return { base64: bytes.subarray(task.payload.offset, task.payload.offset + task.payload.length).toString('base64'), size: bytes.length };
      }
      if (task.kind === 'storage.remove') return { removed: kept.delete(task.payload.key) };
      throw Object.assign(new Error('nope'), { code: 'UNSUPPORTED_TASK' });
    });
    const add = (relativePath) => api(server, `/api/projects/${project.id}/datasets/from-computer`, {
      method: 'POST', token: alice.token, body: { folderId: 0, folderName: 'sequencing', relativePath, fileType: 'visium_zip' },
    });
    try {
      await vi.waitFor(async () => expect(await getRunnerStore(dbmod).listActiveRunnerIds()).toContain(laptop.runnerId));
      const good = await add('good.zip');
      expect(good.status).toBe(201);
      expect(good.data).toMatchObject({ fileType: 'visium_zip', validationStatus: 'valid', storedOnRunnerId: laptop.runnerId });
      expect(reads.length).toBeGreaterThan(0);
      expect(reads.every((read) => read.length <= 1024 * 1024)).toBe(true);

      const partial = await add('partial.zip');
      expect(partial.data).toMatchObject({ validationStatus: 'invalid', validationErrors: [expect.stringMatching(/missing/)] });
      const hd = await add('hd.zip');
      expect(hd.data).toMatchObject({ validationStatus: 'valid', metadata: { spatial: { layout: 'visium_hd', binSizesUm: [8] } } });

      // A file kept on a computer can be checked again; a server upload cannot.
      const recheck = await api(server, `/api/projects/${project.id}/datasets/${hd.data.id}/check-again`, { method: 'POST', token: alice.token, body: {} });
      expect(recheck.status).toBe(200);
      expect(recheck.data).toMatchObject({ id: hd.data.id, validationStatus: 'valid' });
      kept.set([...kept.keys()].find((key) => key.includes(partial.data.id)), bundles['good.zip']);
      const again = await api(server, `/api/projects/${project.id}/datasets/${partial.data.id}/check-again`, { method: 'POST', token: alice.token, body: {} });
      expect(again.status).toBe(409);
      expect(again.data.error).toMatch(/changed after it was added/);

      // Removing one nothing has used deletes the copy on the computer.
      const gone = await api(server, `/api/projects/${project.id}/datasets/${hd.data.id}`, { method: 'DELETE', token: alice.token });
      expect(gone.data).toEqual({ id: hd.data.id, deleted: true });
      expect([...kept.keys()].some((key) => key.includes(hd.data.id))).toBe(false);
    } finally {
      await runner.stop();
    }
  });

  it('offers the runner download to signed-in users', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    expect((await api(server, '/api/runners/download')).status).toBe(401);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/runners/download`, {
      headers: { Cookie: `${config.sessionCookieName()}=${encodeURIComponent(alice.token)}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('cairn-runner.tar.gz');
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
    const listing = require('child_process').execFileSync('tar', ['-tz'], { input: body }).toString().split('\n');
    expect(listing).toEqual(expect.arrayContaining(['cairn-runner/cairn-runner.cjs', 'cairn-runner/r-backend/plumber.R', 'cairn-runner/r-backend/expert-runner.R']));
    expect(listing.some((entry) => /tests?\/|Dockerfile|\/\.|backend\/(?!$)/.test(entry.replace('r-backend/', '')))).toBe(false);
  });

  it('sends live R requests for a user with an offline runner back with a clear message', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const paired = await pairRunner(server, alice);
    await dbmod.query(`UPDATE compute_runners SET last_seen_at = now() - interval '10 minutes' WHERE id = $1`, [paired.runnerId]);
    const res = await api(server, '/api/r/health', { token: alice.token });
    expect(res.status).toBe(503);
    expect(res.data.code).toBe('RUNNER_OFFLINE');
    expect(res.data.error).toMatch(/^"Lab workstation" is offline\./);
  });

  it('moves a new pipeline run waiting for an offline computer to the server, and keeps runs that need that computer', async () => {
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const bob = await createUserWithToken({ email: 'bob@example.com' });
    const paired = await pairRunner(server, alice);
    const org = await api(server, '/api/organizations', { method: 'POST', token: alice.token, body: { name: 'Lab' } });
    const project = await api(server, '/api/projects', { method: 'POST', token: alice.token, body: { organizationId: org.data.id, name: 'P' } });
    expect(project.status).toBe(201);
    const pid = project.data.id;
    const insertDataset = (id, runnerId) => dbmod.query(
      `INSERT INTO datasets (id, project_id, owner_user_id, created_by_user_id, file_type, upload_status, validation_status, stored_on_runner_id)
       VALUES ($1, $2, $3, $3, '10x_h5', 'uploaded', 'valid', $4)`, [id, pid, alice.user.id, runnerId]);
    await insertDataset('ds_server', null);
    await insertDataset('ds_laptop', paired.runnerId);
    // Pipeline runs carry an input record, as real ones do.
    const insertObject = (id) => dbmod.query(
      `INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type) VALUES ($1, $2, $3, 'seurat_object')`, [id, alice.user.id, pid]);
    await insertObject('ao_0a0a0a0a0a0a0a0a0a0a0a01');
    await insertObject('ao_0a0a0a0a0a0a0a0a0a0a0a02');
    const insertJob = async (id, jobType, datasetId, objectId = null) => {
      await dbmod.query(`INSERT INTO jobs (id, owner_user_id, project_id, dataset_id, job_type, status, parameters_json, analysis_object_id)
        VALUES ($1, $2, $3, $4, $5, 'queued', '{}', $6)`, [id, alice.user.id, pid, datasetId, jobType, objectId]);
    };
    await insertJob('job_a1', 'seurat.pipeline.v1', 'ds_server', 'ao_0a0a0a0a0a0a0a0a0a0a0a01');
    await insertJob('job_b2', 'seurat.pipeline.v1', 'ds_laptop');
    await insertJob('job_c3', 'r.runtime.check', null);
    // An input saved by an earlier run on the computer stays with it.
    await insertJob('job_d4', 'seurat.pipeline.v1', 'ds_server', 'ao_0a0a0a0a0a0a0a0a0a0a0a02');
    await dbmod.query(`UPDATE jobs SET status = 'completed', runner_id = $1 WHERE id = 'job_c3'`, [paired.runnerId]);
    await dbmod.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, result_analysis_object_id, created_by_user_id, artifact_type, storage_kind, status, storage_uri)
       VALUES ('art_onlaptop', $1, 'job_c3', 'ao_0a0a0a0a0a0a0a0a0a0a0a02', $2, 'checkpoint', 'local_internal', 'available', $3)`,
      [pid, alice.user.id, storage.projectStorageFileKey(pid, 'artifacts', 'art_onlaptop', 'checkpoint.rds')]);
    const runnerOf = async (id) => (await dbmod.query('SELECT runner_id FROM jobs WHERE id = $1', [id])).rows[0].runner_id;
    expect(await runnerOf('job_a1')).toBe(paired.runnerId);

    const move = (id, token = alice.token) => api(server, `/api/projects/${pid}/jobs/${id}/run-on-server`, { method: 'POST', token, body: {} });
    const moved = await move('job_a1');
    expect(moved.status).toBe(200);
    expect(moved.data.runnerId).toBeNull();
    expect(moved.data.logs.map((entry) => entry.message)).toContain('Moved from the computer to this server.');
    expect(await runnerOf('job_a1')).toBeNull();
    // The server's own worker now claims it.
    expect((await dbmod.claimNextJob('worker_local', { leaseSeconds: 30 })).id).toBe('job_a1');
    expect((await move('job_a1')).status).toBe(409);

    // One the computer had started is checked for a result there, never run twice.
    await insertJob('job_e5', 'seurat.pipeline.v1', 'ds_server');
    await dbmod.query(`UPDATE jobs SET last_worker_error = '{"code":"R_TIMEOUT_RECOVERY_PENDING"}' WHERE id = 'job_e5'`);
    const started = await move('job_e5');
    expect(started.status).toBe(409);
    expect(started.data).toMatchObject({ code: 'JOB_NOT_MOVABLE', error: expect.stringMatching(/already started on that computer/) });
    expect(await runnerOf('job_e5')).toBe(paired.runnerId);

    const kept = await move('job_b2');
    expect(kept.status).toBe(409);
    expect(kept.data).toMatchObject({ code: 'JOB_NOT_MOVABLE', error: expect.stringMatching(/kept on that computer/) });
    expect((await move('job_c3')).status).toBe(409);
    const saved = await move('job_d4');
    expect(saved.status).toBe(409);
    expect(saved.data.error).toMatch(/saved version kept on that computer\. Copy it to the server first/);
    expect(await runnerOf('job_b2')).toBe(paired.runnerId);
    expect([403, 404]).toContain((await move('job_b2', bob.token)).status);
    // Once the saved version has been copied to the server, the run can move.
    const local = storage.createLocalStorageProvider({ root: config.storageRoot() });
    const copied = local.resolveKey(storage.projectStorageFileKey(pid, 'artifacts', 'art_onlaptop', 'checkpoint.rds'));
    fs.mkdirSync(path.dirname(copied), { recursive: true });
    fs.writeFileSync(copied, 'rds');
    expect((await move('job_d4')).status).toBe(200);
    expect(await runnerOf('job_d4')).toBeNull();
  });
});

describe.skipIf(!CONFIGURED)('saved versions on another computer', () => {
  afterAll(async () => { await dbmod.close(); });
  beforeEach(async () => { await dbmod.resetSchemaForTests(); });

  it('refuses a job that reads a saved version stored on a computer other than the default', async () => {
    const { createRunnerIntegration } = require('./runners');
    const alice = await createUserWithToken({ email: 'alice@example.com' });
    const store = getRunnerStore(dbmod);
    const pairAs = async (name) => {
      const start = await store.startPairing({ name, platform: 'win32-x64' });
      return store.approvePairing(alice.user.id, start.userCode, { name });
    };
    const laptop = await pairAs('dana-laptop');
    const producing = await dbmod.createJob(alice.user.id, { jobType: 'r.runtime.check' });
    await dbmod.query(`INSERT INTO analysis_objects (id, owner_user_id, project_id, object_type) VALUES ('ao_saved', $1, 'proj_x', 'seurat_object')`, [alice.user.id]);
    await dbmod.query(
      `INSERT INTO job_artifacts (id, project_id, job_id, result_analysis_object_id, created_by_user_id, artifact_type, storage_kind)
       VALUES ('art_ckpt', 'proj_x', $1, 'ao_saved', $2, 'checkpoint', 'local_internal')`, [producing.id, alice.user.id]);
    const integration = createRunnerIntegration({ db: dbmod, computeMode: 'hybrid', logger: silentLogger });

    await expect(integration.checkObjectPlacement(alice.user.id, 'proj_x', 'ao_saved')).resolves.toBeUndefined();
    const desk = await pairAs('vm');
    await store.setDefaultRunner(alice.user.id, desk.id);
    await expect(integration.checkObjectPlacement(alice.user.id, 'proj_x', 'ao_saved'))
      .rejects.toMatchObject({ code: 'DATA_ON_OTHER_COMPUTER', message: expect.stringContaining('"dana-laptop"') });
    await expect(integration.checkObjectPlacement(alice.user.id, 'proj_other', 'ao_saved')).resolves.toBeUndefined();
    expect(laptop.id).not.toBe(desk.id);

    // An agent plan on that saved version goes to the computer holding it,
    // and says so when that computer is offline.
    await dbmod.query(`UPDATE compute_runners SET last_seen_at = now() - interval '10 minutes' WHERE id = $1`, [laptop.id]);
    await expect(integration.attestRuntimeForUser(alice.user.id, { projectId: 'proj_x', analysisObjectId: 'ao_saved' }))
      .rejects.toMatchObject({ code: 'RUNNER_OFFLINE', message: expect.stringContaining('"dana-laptop", which is offline') });
    // Nor does it ever go to someone else's computer.
    const bob = await createUserWithToken({ email: 'bob@example.com' });
    await expect(integration.attestRuntimeForUser(bob.user.id, { projectId: 'proj_x', analysisObjectId: 'ao_saved' }))
      .rejects.toMatchObject({ code: 'INPUT_NOT_APPLICABLE' });
    await expect(integration.checkObjectPlacement(bob.user.id, 'proj_x', 'ao_saved'))
      .rejects.toMatchObject({ message: expect.stringContaining("another member's computer") });
  });
});
