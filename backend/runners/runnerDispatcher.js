'use strict';

// Runs one job loop per online compute runner inside the server process. Each
// loop claims only the jobs assigned to its runner and executes the normal
// handlers with an R caller and storage provider that forward to that runner.
// The loops are light: they spend almost all their time waiting on the runner.

const crypto = require('crypto');
const { createJobWorker, DEFAULT_HANDLERS } = require('../jobWorker');
const fs = require('fs');
const storage = require('../storage');
const { capabilitiesFromHealth, createRunnerRCaller, createRunnerStorageProvider, createRunnerSandbox, ARTIFACT_PULL_MAX_BYTES } = require('./remoteCompute');

// Every job type runs on runners. Agent-written R (expert.r.v1) runs there
// only with kernel-confined writes; the runner refuses it otherwise.
const RUNNER_JOB_TYPES = Object.freeze(Object.keys(DEFAULT_HANDLERS));

function createRunnerDispatcher({
  db, store, localProvider, deriveRObjectStateKey, logger = console, copySharedVersions = async () => {},
  scanIntervalMs = 5000, pollIntervalMs = 2000, leaseSeconds, createWorker = createJobWorker,
  wakeSource = null,
}) {
  const workers = new Map();
  // Runners whose loop was started for an earlier connection.
  const outdated = new Set();
  // Artifact keys already present on the server, so each scan only checks new ones.
  const present = new Set();
  let backfilling = null;
  // Saved versions being copied, by runner, so a slow computer holds up only its own.
  const copyingVersions = new Map();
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
      // The computer was connected again: its R now signs with another token,
      // so this loop must not take jobs. The next scan starts a new one.
      if ((await store.getRunnerApiToken(runnerId)) !== rApiToken) {
        outdated.add(runnerId);
        return { ready: false, reason: 'RUNNER_RECONNECTED' };
      }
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
        // Handlers check these (pathway enrichment, CellChat) against the
        // runner's own R, not the server's.
        capabilities: capabilitiesFromHealth(health.body),
      };
    };
    return createWorker({
      claimGate,
      db,
      runnerId,
      executionTargets: ['local'],
      allowedJobTypes: RUNNER_JOB_TYPES,
      pollIntervalMs,
      wakeSource,
      ...(leaseSeconds ? { leaseSeconds } : {}),
      callR,
      storageProvider,
      // Approved methods and workflow steps run in a fresh R process on the runner.
      runExpertSandbox: createRunnerSandbox({ store, runnerId, callR, localProvider }),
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
    if (!backfilling && localProvider) {
      backfilling = backfillArtifacts([...active])
        .catch((error) => logger.warn(`[runners] result copy scan failed (${error && error.code ? error.code : (error && error.message) || 'error'}).`))
        .finally(() => { backfilling = null; });
    }
    for (const runnerId of active) {
      if (stopping || copyingVersions.has(runnerId)) continue;
      copyingVersions.set(runnerId, copySharedVersions(runnerId, { isStopping: () => stopping })
        .catch((error) => logger.warn(`[runners] saved version copy scan failed (${(error && error.code) || 'error'}).`))
        .finally(() => copyingVersions.delete(runnerId)));
    }
    for (const runnerId of outdated) {
      const worker = workers.get(runnerId);
      workers.delete(runnerId);
      if (worker) worker.stop().catch(() => {});
    }
    outdated.clear();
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

  // Result files of runner jobs that are not on the server yet (recorded before
  // results were copied back, or while the copy failed) are fetched while their
  // runner is online. Checkpoints stay on the runner.
  async function backfillArtifacts(runnerIds) {
    for (const runnerId of runnerIds) {
      if (stopping) return;
      const { rows } = await db.query(
        `SELECT a.storage_uri, a.size_bytes, a.checksum_sha256 FROM job_artifacts a JOIN jobs j ON j.id = a.job_id
          WHERE j.runner_id = $1 AND a.storage_uri LIKE 'projects/%/artifacts/%'
            AND a.size_bytes > 0 AND a.size_bytes <= $2
          ORDER BY a.created_at DESC LIMIT 200`,
        [runnerId, ARTIFACT_PULL_MAX_BYTES]
      );
      const provider = createRunnerStorageProvider({ store, runnerId, localProvider });
      for (const row of rows) {
        if (stopping || present.has(row.storage_uri)) continue;
        let local = false;
        try { local = fs.existsSync(localProvider.resolveKey(row.storage_uri)); } catch { local = false; }
        if (!local && storage.isProjectStorageKey(row.storage_uri, { kind: 'artifacts' })) {
          try {
            await provider.inspect(row.storage_uri, { sizeBytes: Number(row.size_bytes), checksumSha256: row.checksum_sha256 || undefined });
            local = true;
          } catch (error) {
            logger.warn(`[runners] could not copy a result file from runner (${error && error.code ? error.code : 'error'}).`);
            continue;
          }
        }
        if (local) present.add(row.storage_uri);
      }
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
    wakeSource?.start?.();
    scanning = scan().finally(() => { scanning = null; schedule(); });
  }

  async function stop() {
    running = false;
    stopping = true;
    if (timer) clearTimeout(timer);
    if (scanning) await scanning;
    if (backfilling) await backfilling;
    // Copies of saved versions are not waited for: the next start continues them.
    const all = [...workers.values()];
    workers.clear();
    await Promise.all(all.map((worker) => worker.stop()));
  }

  return { start, stop, scan, activeRunnerIds: () => [...workers.keys()] };
}

module.exports = { createRunnerDispatcher, RUNNER_JOB_TYPES };
