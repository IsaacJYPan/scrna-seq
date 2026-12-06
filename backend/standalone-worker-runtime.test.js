import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

const {
  STANDALONE_WORKER_DEFAULTS,
  parseAllowedJobTypes,
  parseStandaloneWorkerConfig,
  JOB_LANES,
  ensureStorageProbe,
  removeStorageProbe,
  createStandaloneWorkerRuntime,
} = require('./workerRuntime');
const { STORAGE_PROBE_PREFIX, STORAGE_PROBE_CONTENT, resolveRComputeConfig } = require('./rRuntime');
const { createRoutedRCaller, isComputeRoutedRequest } = require('./rWorkerBridge');
const workerEntry = require('../worker.js');
const { silentLogger } = require('./_test-helpers');

const tempRoots = [];

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scrna-worker-runtime-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  vi.useRealTimers();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function runtimeConfig(overrides = {}) {
  return {
    enabled: true,
    pollIntervalMs: 5,
    leaseSeconds: 30,
    concurrency: 1,
    poolSize: 3,
    poolSlot: 1,
    minFreeMemoryMb: 1,
    drainTimeoutMs: 1000,
    startupTimeoutMs: 20,
    startupRetryMs: 1,
    healthHost: '127.0.0.1',
    healthPort: 0,
    reportReadiness: true,
    allowedJobTypes: null,
    ...overrides,
  };
}

function fakeDb(overrides = {}) {
  const topologyLock = {
    check: vi.fn(async () => true),
    release: vi.fn(async () => {}),
  };
  return {
    initSchema: vi.fn(async () => {}),
    checkHealth: vi.fn(async () => true),
    acquireStandaloneWorkerLock: vi.fn(async () => topologyLock),
    reportStandaloneWorkerRuntimeState: vi.fn(async () => {}),
    topologyLock,
    close: vi.fn(async () => {}),
    ...overrides,
  };
}

function fakeWorker(overrides = {}) {
  let running = false;
  return {
    workerId: 'worker_runtime_test',
    start: vi.fn(() => { running = true; }),
    stop: vi.fn(async () => { running = false; }),
    runOnce: vi.fn(async () => ({ status: 'idle' })),
    isRunning: () => running,
    ...overrides,
  };
}

function request(address, route) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: address.port, path: route }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
  });
}

function makeRuntime(overrides = {}) {
  const db = overrides.db || fakeDb();
  const worker = overrides.worker || fakeWorker();
  const root = overrides.root || tempRoot();
  const runtime = createStandaloneWorkerRuntime({
    workerConfig: overrides.workerConfig || runtimeConfig(),
    rConfig: {
      mode: 'external', baseUrl: 'http://127.0.0.1:8000', protocol: 'http:',
      hostname: '127.0.0.1', port: 8000, token: 'x'.repeat(32),
    },
    db,
    storageProvider: { root, remove() {} },
    availableMemoryBytes: overrides.availableMemoryBytes || (() => 8 * 1024 * 1024 * 1024),
    probeRReadiness: overrides.probeRReadiness || (async () => ({
      status: 'ok', storage_shared: true,
      capabilities: { pathwayEnrichment: true, cellChat: true },
    })),
    createJobWorker: overrides.createJobWorker || (() => worker),
    rComputeConfig: overrides.rComputeConfig === undefined ? null : overrides.rComputeConfig,
    startOwnedComputeR: overrides.startOwnedComputeR,
    claimWaitMs: overrides.claimWaitMs,
    claimRetryMs: overrides.claimRetryMs,
    logger: silentLogger(),
  });
  return { runtime, db, worker, root };
}

describe('standalone worker configuration', () => {
  it('keeps the process single-slot and rejects silent parallelism/resource drift', () => {
    const env = {
      ENABLE_JOB_WORKER: 'true',
      JOB_WORKER_CONCURRENCY: '1',
      JOB_WORKER_MIN_FREE_MEMORY_MB: '2048',
      JOB_WORKER_HEALTH_PORT: '0',
    };
    const parsed = parseStandaloneWorkerConfig(env, { logger: silentLogger() });
    expect(parsed.concurrency).toBe(1);
    expect(parsed.minFreeMemoryMb).toBe(2048);
    expect(STANDALONE_WORKER_DEFAULTS.drainTimeoutMs).toBeGreaterThan(600000);
    expect(() => parseStandaloneWorkerConfig({ ...env, JOB_WORKER_CONCURRENCY: '2' }, { logger: silentLogger() }))
      .toThrow(/between 1 and 1/);
    expect(() => parseStandaloneWorkerConfig({ ...env, JOB_WORKER_MIN_FREE_MEMORY_MB: '0' }, { logger: silentLogger() }))
      .toThrow(/between/);
  });

  it('accepts only registered explicit capabilities; unset means the historical all-types policy', () => {
    expect(parseAllowedJobTypes(undefined)).toBeNull();
    expect(parseAllowedJobTypes('generic,seurat.pipeline.v1')).toEqual(['generic', 'seurat.pipeline.v1']);
    expect(() => parseAllowedJobTypes('generic,evil.dynamic.r')).toThrow(/unregistered/);
  });

  it('worker entrypoint import is side-effect free', () => {
    expect(typeof workerEntry.main).toBe('function');
  });
});

describe('standalone worker readiness and drain lifecycle', () => {
  it('creates a safe shared-storage marker and rejects substitution', () => {
    const root = tempRoot();
    const nonce = 'a'.repeat(32);
    const probe = ensureStorageProbe(root, { nonce });
    expect(path.basename(probe.path)).toBe(`${STORAGE_PROBE_PREFIX}${nonce}`);
    expect(fs.readFileSync(probe.path, 'utf8')).toBe(STORAGE_PROBE_CONTENT);
    fs.writeFileSync(probe.path, 'tampered\n');
    expect(() => ensureStorageProbe(root, { nonce })).toThrow(/invalid/);
    expect(removeStorageProbe(probe)).toBe(true);
  });

  it('becomes ready only after DB, storage, R, and memory checks pass', async () => {
    const { runtime, db, worker, root } = makeRuntime();
    const started = await runtime.start();
    expect(db.initSchema).toHaveBeenCalledTimes(1);
    expect(db.checkHealth).toHaveBeenCalled();
    expect(worker.start).toHaveBeenCalledTimes(1);
    expect(started.ready).toBe(true);
    const live = await request(started.healthAddress, '/livez');
    const ready = await request(started.healthAddress, '/readyz');
    expect(live).toEqual({ status: 200, body: { status: 'live' } });
    expect(ready).toEqual({ status: 200, body: { status: 'ready' } });
    expect(await runtime.shutdown()).toBe(0);
    expect(db.close).toHaveBeenCalledTimes(1);
    expect(db.topologyLock.release).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(root).filter((name) => name.startsWith(STORAGE_PROBE_PREFIX))).toEqual([]);
  });

  it('publishes ready then draining runtime status around the worker lifecycle', async () => {
    const db = fakeDb();
    const { runtime } = makeRuntime({ db });

    await runtime.start();
    expect(db.reportStandaloneWorkerRuntimeState).toHaveBeenCalledWith('ready', {
      slot: 1,
      capabilities: { pathwayEnrichment: true, cellChat: true },
    });

    await runtime.shutdown();
    expect(db.reportStandaloneWorkerRuntimeState).toHaveBeenLastCalledWith('draining', {
      slot: 1,
      capabilities: { pathwayEnrichment: true, cellChat: true },
    });
  });

  it('fails closed and never constructs a worker when R readiness misses the startup deadline', async () => {
    const create = vi.fn(() => fakeWorker());
    const { runtime } = makeRuntime({
      workerConfig: runtimeConfig({ startupTimeoutMs: 5, startupRetryMs: 1 }),
      probeRReadiness: async () => { throw Object.assign(new Error('secret internal URL'), { code: 'R_NOT_READY' }); },
      createJobWorker: create,
    });
    await expect(runtime.start()).rejects.toMatchObject({ code: 'R_NOT_READY' });
    expect(create).not.toHaveBeenCalled();
  });

  it('fails closed before claiming when the memory admission reservation is unavailable', async () => {
    const create = vi.fn(() => fakeWorker());
    const { runtime } = makeRuntime({
      workerConfig: runtimeConfig({ startupTimeoutMs: 5, startupRetryMs: 1, minFreeMemoryMb: 1024 }),
      availableMemoryBytes: () => 512 * 1024 * 1024,
      createJobWorker: create,
    });
    await expect(runtime.start()).rejects.toMatchObject({ code: 'MEMORY_ADMISSION_PAUSED' });
    expect(create).not.toHaveBeenCalled();
  });

  it('cleans up a health-port bind failure and permits a safe retry', async () => {
    const blocker = http.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const blockedPort = blocker.address().port;
    const { runtime } = makeRuntime({
      workerConfig: runtimeConfig({ healthPort: blockedPort }),
    });
    await expect(runtime.start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(runtime.snapshot().ready).toBe(false);
    await new Promise((resolve) => blocker.close(resolve));

    await expect(runtime.start({ autoStart: false })).resolves.toMatchObject({ ready: true });
    await runtime.shutdown();
  });

  it('refuses startup when another process owns the global worker slot', async () => {
    const create = vi.fn(() => fakeWorker());
    const db = fakeDb({
      acquireStandaloneWorkerLock: vi.fn(async () => {
        throw Object.assign(new Error('already owned'), { code: 'WORKER_TOPOLOGY_LOCKED' });
      }),
    });
    const { runtime } = makeRuntime({ db, createJobWorker: create });
    await expect(runtime.start()).rejects.toMatchObject({ code: 'WORKER_TOPOLOGY_LOCKED' });
    expect(create).not.toHaveBeenCalled();
  });

  it('waits for an interrupted job in its slot to settle instead of refusing to start', async () => {
    let attempts = 0;
    const db = fakeDb({
      acquireStandaloneWorkerLock: vi.fn(async () => {
        attempts += 1;
        if (attempts < 3) throw Object.assign(new Error('claim'), { code: 'WORKER_ACTIVE_CLAIM_EXISTS' });
        return { check: vi.fn(async () => {}), release: vi.fn(async () => {}) };
      }),
    });
    const { runtime } = makeRuntime({ db, claimWaitMs: 1000, claimRetryMs: 5 });
    await expect(runtime.start({ autoStart: false })).resolves.toMatchObject({ ready: true });
    expect(attempts).toBe(3);
    await runtime.shutdown();
  });

  it('still refuses once an interrupted job outlasts the wait', async () => {
    const db = fakeDb({
      acquireStandaloneWorkerLock: vi.fn(async () => {
        throw Object.assign(new Error('claim'), { code: 'WORKER_ACTIVE_CLAIM_EXISTS' });
      }),
    });
    const { runtime } = makeRuntime({ db, claimWaitMs: 20, claimRetryMs: 5 });
    await expect(runtime.start({ autoStart: false })).rejects.toMatchObject({ code: 'WORKER_ACTIVE_CLAIM_EXISTS' });
  });

  it('treats a post-start topology-lock loss as fatal and drains before exit', async () => {
    let checks = 0;
    const lock = {
      check: vi.fn(async () => {
        checks += 1;
        if (checks > 1) {
          throw Object.assign(new Error('lost'), { code: 'WORKER_TOPOLOGY_LOCK_LOST' });
        }
      }),
      release: vi.fn(async () => {}),
    };
    const db = fakeDb({ acquireStandaloneWorkerLock: vi.fn(async () => lock) });
    const worker = fakeWorker();
    const onFatal = vi.fn();
    // Construct directly so the fatal callback remains an explicit
    // process-boundary seam.
    const root = tempRoot();
    const fatalRuntime = createStandaloneWorkerRuntime({
      workerConfig: runtimeConfig(),
      rConfig: {
        mode: 'external', baseUrl: 'http://127.0.0.1:8000', protocol: 'http:',
        hostname: '127.0.0.1', port: 8000, token: 'x'.repeat(32),
      },
      db,
      storageProvider: { root, remove() {} },
      availableMemoryBytes: () => 8 * 1024 * 1024 * 1024,
      probeRReadiness: async () => ({ status: 'ok', storage_shared: true }),
      createJobWorker: () => worker,
      onFatal,
      logger: silentLogger(),
    });
    await fatalRuntime.start();
    await expect(fatalRuntime.checkDependencies()).resolves.toEqual({
      ready: false, reason: 'WORKER_TOPOLOGY_LOCK_LOST',
    });
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalledWith(1));
    expect(worker.stop).toHaveBeenCalledTimes(1);
    expect(lock.release).toHaveBeenCalledTimes(1);
    expect(fatalRuntime.snapshot().live).toBe(false);
  });

  it('marks readiness 503 before awaiting an in-flight drain and makes shutdown idempotent', async () => {
    let release;
    const stopped = new Promise((resolve) => { release = resolve; });
    const worker = fakeWorker({ stop: vi.fn(() => stopped) });
    const { runtime, db } = makeRuntime({ worker });
    const started = await runtime.start();
    const first = runtime.shutdown();
    expect((await request(started.healthAddress, '/readyz')).status).toBe(503);
    const second = runtime.shutdown();
    expect(second).toBe(first);
    release();
    expect(await first).toBe(0);
    expect(worker.stop).toHaveBeenCalledTimes(1);
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('bounds a stuck drain and exits non-zero without releasing/finalizing work', async () => {
    const worker = fakeWorker({ stop: vi.fn(() => new Promise(() => {})) });
    const { runtime } = makeRuntime({ worker });
    await runtime.start();
    expect(await runtime.shutdown({ timeoutMs: 5 })).toBe(1);
    expect(worker.stop).toHaveBeenCalledTimes(1);
  });
});

describe('background jobs on their own R process', () => {
  const token = 'x'.repeat(32);

  it('puts every registered job type in exactly one lane', () => {
    const { DEFAULT_HANDLERS } = require('./jobWorker');
    const all = [...JOB_LANES.interactive, ...JOB_LANES.compute];
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(Object.keys(DEFAULT_HANDLERS).sort());
    expect(JOB_LANES.compute).toEqual(expect.arrayContaining(['seurat.multisample.v1', 'trusted.method.v1', 'deg.find_markers.v1']));
    const config = parseStandaloneWorkerConfig({ ENABLE_JOB_WORKER: 'true', JOB_WORKER_LANE: 'compute' }, { logger: silentLogger() });
    expect(config.allowedJobTypes).toEqual([...JOB_LANES.compute]);
    expect(() => parseStandaloneWorkerConfig({ ENABLE_JOB_WORKER: 'true', JOB_WORKER_LANE: 'gpu' }, { logger: silentLogger() })).toThrow(/JOB_WORKER_LANE/);
    expect(() => parseStandaloneWorkerConfig({ ENABLE_JOB_WORKER: 'true', JOB_WORKER_LANE: 'compute', JOB_WORKER_ALLOWED_JOB_TYPES: 'generic' }, { logger: silentLogger() })).toThrow(/not both/);
  });

  it('keeps one shared R unless a separate one is configured', () => {
    expect(resolveRComputeConfig({ R_API_TOKEN: token })).toBeNull();
    expect(resolveRComputeConfig({ R_API_TOKEN: token, R_COMPUTE_RUNTIME_MODE: 'owned' }, { slot: 3 }))
      .toMatchObject({ mode: 'owned', baseUrl: 'http://127.0.0.1:8102', port: 8102, token });
    expect(resolveRComputeConfig({ R_API_TOKEN: token, R_COMPUTE_BACKEND_URL: 'http://10.0.0.5:8001' }))
      .toMatchObject({ mode: 'external', baseUrl: 'http://10.0.0.5:8001' });
    expect(() => resolveRComputeConfig({ R_API_TOKEN: token, R_COMPUTE_RUNTIME_MODE: 'both' })).toThrow(/R_COMPUTE_RUNTIME_MODE/);
    expect(() => resolveRComputeConfig({ R_API_TOKEN: token, R_COMPUTE_BACKEND_URL: 'http://example.com:8001' })).toThrow(/allowlisted/);
  });

  it('sends checkpoint and dataset work to the job R and live-session work to the interactive R', async () => {
    const jobKey = `user-7:obj-ao_${'a'.repeat(24)}-job-job_${'b'.repeat(24)}`;
    const liveKey = `user-7:obj-ao_${'a'.repeat(24)}`;
    expect(isComputeRoutedRequest({ objectStateKey: jobKey })).toBe(true);
    expect(isComputeRoutedRequest({})).toBe(true);
    expect(isComputeRoutedRequest({ objectStateKey: liveKey })).toBe(false);
    const interactive = vi.fn(async () => ({ status: 200, body: 'interactive' }));
    Object.defineProperty(interactive, 'verifyCompletionReceipt', { value: () => 'verified' });
    const compute = vi.fn(async () => ({ status: 200, body: 'compute' }));
    const callR = createRoutedRCaller({ interactive, compute });
    expect((await callR({ path: '/object/deg-find-markers', objectStateKey: jobKey })).body).toBe('compute');
    expect((await callR({ path: '/object/seurat-pipeline' })).body).toBe('compute');
    expect((await callR({ path: '/object/checkpoint-save', objectStateKey: liveKey })).body).toBe('interactive');
    expect(callR.verifyCompletionReceipt()).toBe('verified');
    expect(createRoutedRCaller({ interactive, compute: null })).toBe(interactive);
  });

  it('starts, probes before every claim, and stops its own job R after the drain', async () => {
    const order = [];
    const owned = { stop: vi.fn(async () => { order.push('r-stopped'); }) };
    const startOwnedComputeR = vi.fn(() => owned);
    const probed = [];
    const worker = fakeWorker({ stop: vi.fn(async () => { order.push('drained'); }) });
    const { runtime } = makeRuntime({
      worker,
      rComputeConfig: { mode: 'owned', baseUrl: 'http://127.0.0.1:8100', protocol: 'http:', hostname: '127.0.0.1', port: 8100, token },
      startOwnedComputeR,
      probeRReadiness: async (config) => {
        probed.push(config.port);
        return { status: 'ok', storage_shared: true, runtime_session_id: `session-${config.port}`,
          capabilities: config.port === 8100 ? { pathwayEnrichment: true, cellChat: false } : {} };
      },
    });
    await runtime.start({ autoStart: false });
    expect(startOwnedComputeR).toHaveBeenCalledWith(expect.objectContaining({ port: 8100, token }));
    probed.length = 0;
    const admission = await runtime.checkDependencies();
    expect(probed).toEqual([8000, 8100]);
    expect(admission.capabilities).toEqual({ pathwayEnrichment: true, cellChat: false });
    // Live-state recovery stays bound to the interactive R's identity.
    expect(admission.rRuntimeInstanceHash).toBe(require('crypto').createHash('sha256').update('session-8000').digest('hex'));
    await runtime.shutdown();
    expect(order).toEqual(['drained', 'r-stopped']);
  });

  it('is not ready while the job R is down', async () => {
    const { runtime } = makeRuntime({
      rComputeConfig: { mode: 'external', baseUrl: 'http://127.0.0.1:8100', protocol: 'http:', hostname: '127.0.0.1', port: 8100, token },
      probeRReadiness: async (config) => {
        if (config.port === 8100) throw Object.assign(new Error('down'), { code: 'R_UNREACHABLE' });
        return { status: 'ok', storage_shared: true };
      },
    });
    await expect(runtime.start({ autoStart: false })).rejects.toMatchObject({ code: 'R_UNREACHABLE' });
  });
});
