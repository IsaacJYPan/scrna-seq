'use strict';

// Runs one job loop per online compute runner inside the server process. Each
// loop claims only the jobs assigned to its runner and executes the normal
// handlers with an R caller and storage provider that forward to that runner.
// The loops are light: they spend almost all their time waiting on the runner.

const crypto = require('crypto');
const { createJobWorker, DEFAULT_HANDLERS } = require('../jobWorker');
const { createRunnerRCaller, createRunnerStorageProvider } = require('./remoteCompute');

// Expert R runs in a separate sandbox service and is not offered on runners yet.
const RUNNER_JOB_TYPES = Object.freeze(Object.keys(DEFAULT_HANDLERS).filter((type) => type !== 'expert.r.v1'));

function createRunnerDispatcher({
  db, store, localProvider, deriveRObjectStateKey, logger = console,
  scanIntervalMs = 5000, pollIntervalMs = 2000, leaseSeconds, createWorker = createJobWorker,
}) {
  const workers = new Map();
  let timer = null;
  let scanning = null;
  let running = false;
  let stopping = false;

  async function workerFor(runnerId) {
    const rApiToken = await store.getRunnerApiToken(runnerId);
    if (!rApiToken) return null;
    const callR = createRunnerRCaller({ store, runnerId, rApiToken, localProvider });
    const storageProvider = createRunnerStorageProvider({ store, runnerId, localProvider });
    // Probe the runner's R only when it has queued work, then claim. A single
    // Plumber process answers /health only after earlier requests finish, which
    // gives the same recovery barrier as the server's own R.
    const claimGate = async () => {
      const queued = await db.query(
        `SELECT 1 FROM jobs WHERE runner_id = $1 AND status = 'queued' LIMIT 1`, [runnerId]);
      if (!queued.rows[0]) return { ready: false, reason: 'IDLE' };
      let health;
      try {
        health = await callR({ method: 'GET', path: '/health', timeoutMs: 15000 });
      } catch {
        return { ready: false, reason: 'RUNNER_UNREACHABLE' };
      }
      if (!health || health.status !== 200) return { ready: false, reason: 'RUNNER_R_NOT_READY' };
      const sessionId = health.body && typeof health.body.runtime_session_id === 'string' ? health.body.runtime_session_id : null;
      return {
        ready: true,
        recoveryBarrierSafe: true,
        rRuntimeInstanceHash: sessionId ? crypto.createHash('sha256').update(`${runnerId}:${sessionId}`).digest('hex') : null,
      };
    };
    return createWorker({
      claimGate,
      db,
      runnerId,
      executionTargets: ['local'],
      allowedJobTypes: RUNNER_JOB_TYPES,
      pollIntervalMs,
      ...(leaseSeconds ? { leaseSeconds } : {}),
      callR,
      storageProvider,
      deriveRObjectStateKey,
      logger,
    });
  }

  async function scan() {
    let active;
    try {
      active = new Set(await store.listActiveRunnerIds());
      await store.pruneTasks();
    } catch (error) {
      logger.warn(`[runners] scan failed (${error && error.code ? error.code : 'error'}).`);
      return;
    }
    for (const runnerId of active) {
      if (workers.has(runnerId) || stopping) continue;
      const worker = await workerFor(runnerId);
      if (!worker) continue;
      workers.set(runnerId, worker);
      worker.start();
    }
    // A runner that went offline keeps its loop until its in-flight job
    // settles; stop() waits for the current tick.
    for (const [runnerId, worker] of workers) {
      if (active.has(runnerId)) continue;
      workers.delete(runnerId);
      worker.stop().catch(() => {});
    }
  }

  function schedule() {
    if (!running) return;
    timer = setTimeout(async () => {
      scanning = scan();
      await scanning;
      scanning = null;
      schedule();
    }, scanIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function start() {
    if (running) return;
    running = true;
    stopping = false;
    scanning = scan().finally(() => { scanning = null; schedule(); });
  }

  async function stop() {
    running = false;
    stopping = true;
    if (timer) clearTimeout(timer);
    if (scanning) await scanning;
    const all = [...workers.values()];
    workers.clear();
    await Promise.all(all.map((worker) => worker.stop()));
  }

  return { start, stop, scan, activeRunnerIds: () => [...workers.keys()] };
}

module.exports = { createRunnerDispatcher, RUNNER_JOB_TYPES };
