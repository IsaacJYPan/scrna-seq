'use strict';

// Compute runners: machines the user provides that run R for them. This store
// owns pairing, runner credentials and the task queue the server uses to send
// R requests and storage operations to a runner. Runners only ever pull work;
// the server never connects to them, so a runner behind NAT or a firewall works.

const crypto = require('crypto');
const { EventEmitter } = require('events');

const PAIRING_TTL_MS = 10 * 60 * 1000;
const ONLINE_WINDOW_MS = 60 * 1000;
const MAX_TASK_TIMEOUT_MS = 2 * 60 * 60 * 1000 + 60 * 1000;
const TASK_KINDS = new Set(['r.http', 'storage.inspect', 'storage.remove', 'storage.read', 'storage.readRange', 'storage.upload', 'storage.fetch', 'sandbox.run', 'imports.list', 'imports.copy']);
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';
const RUNNER_TOKEN_PREFIX = 'trr_';

// Shown on a run that ended because its computer was disconnected.
const DISCONNECTED_JOB_ERROR = {
  code: 'RUNNER_DISCONNECTED',
  message: 'This run stopped because the computer it was on was disconnected. Run it again on the server or another computer.',
};

function codedError(code, message, status) {
  return Object.assign(new Error(message), { code, status });
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function randomUserCode() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += USER_CODE_ALPHABET[bytes[i] % USER_CODE_ALPHABET.length];
    if (i === 3) out += '-';
  }
  return out;
}

function normalizeUserCode(value) {
  const compact = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (compact.length !== 8) return null;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

// The key a computer keeps beside the files it stores. Anything else is ignored,
// so an older runner simply connects as a new computer.
function computerKeyHash(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? sha256(value) : null;
}

function cleanLabel(value, max) {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

function publicRunner(row, defaultRunnerId) {
  const lastSeen = row.last_seen_at ? new Date(row.last_seen_at) : null;
  return {
    id: row.id,
    name: row.name,
    platform: row.platform || null,
    agentVersion: row.agent_version || null,
    rVersion: row.r_version || null,
    lastSeenAt: lastSeen ? lastSeen.toISOString() : null,
    online: Boolean(lastSeen && Date.now() - lastSeen.getTime() < ONLINE_WINDOW_MS),
    createdAt: new Date(row.created_at).toISOString(),
    isDefault: Boolean(defaultRunnerId && defaultRunnerId === row.id),
  };
}

function createRunnerStore({ query, connect }) {
  if (typeof query !== 'function') throw new Error('createRunnerStore requires query().');
  const events = new EventEmitter();
  events.setMaxListeners(0);
  let closing = false;

  async function withClient(fn) {
    const pool = await connect();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* connection already failed */ }
      throw error;
    } finally {
      client.release();
    }
  }

  // ── Pairing ────────────────────────────────────────────────────────────
  async function startPairing({ name, platform, computerKey } = {}) {
    const deviceCode = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    await query('DELETE FROM compute_runner_pairings WHERE expires_at < now() - interval \'1 day\'');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const userCode = randomUserCode();
      try {
        await query(
          `INSERT INTO compute_runner_pairings (device_code_hash, user_code, requested_name, platform, expires_at, computer_key_hash)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [sha256(deviceCode), userCode, cleanLabel(name, 80), cleanLabel(platform, 80), expiresAt, computerKeyHash(computerKey)]
        );
        return { deviceCode, userCode, expiresAt: expiresAt.toISOString(), intervalSeconds: 3 };
      } catch (error) {
        if (error && error.code === '23505') continue;
        throw error;
      }
    }
    throw codedError('PAIRING_UNAVAILABLE', 'Could not create a pairing code.', 503);
  }

  async function approvePairing(userId, userCodeInput, { name } = {}) {
    const userCode = normalizeUserCode(userCodeInput);
    if (!userCode) throw codedError('INVALID_PAIRING_CODE', 'Enter the 8-character code shown by the runner.', 400);
    return withClient(async (client) => {
      const found = await client.query(
        `SELECT * FROM compute_runner_pairings WHERE user_code = $1 FOR UPDATE`, [userCode]);
      const pairing = found.rows[0];
      if (!pairing || new Date(pairing.expires_at).getTime() < Date.now()) {
        throw codedError('INVALID_PAIRING_CODE', 'That code is wrong or has expired. Start pairing again on the runner.', 400);
      }
      if (pairing.runner_id) throw codedError('PAIRING_ALREADY_APPROVED', 'That code was already used.', 409);
      const runnerToken = `${RUNNER_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
      const rApiToken = crypto.randomBytes(32).toString('hex');
      // The same computer, connected again by the same person, gets its earlier
      // record back with new credentials, so what it stores can be opened again.
      // The old credentials stop working. It keeps its name unless given another,
      // and shows as offline until its runner is started.
      const earlier = pairing.computer_key_hash ? await client.query(
        `UPDATE compute_runners
            SET token_hash = $3, r_api_token = $4, platform = COALESCE($5, platform),
                name = COALESCE($6, name), revoked_at = NULL,
                last_seen_at = CASE WHEN last_seen_at IS NOT NULL THEN LEAST(last_seen_at, now() - ($7::int * interval '1 millisecond')) END
          WHERE owner_user_id = $1 AND computer_key_hash = $2 RETURNING *`,
        [Number(userId), pairing.computer_key_hash, sha256(runnerToken), rApiToken, pairing.platform, cleanLabel(name, 80), ONLINE_WINDOW_MS]
      ) : { rows: [] };
      const reconnected = Boolean(earlier.rows[0]);
      const runner = earlier.rows[0] || (await client.query(
        `INSERT INTO compute_runners (id, owner_user_id, name, token_hash, r_api_token, platform, computer_key_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [`runner_${crypto.randomBytes(12).toString('hex')}`, Number(userId), cleanLabel(name, 80) || pairing.requested_name || 'My computer',
          sha256(runnerToken), rApiToken, pairing.platform, pairing.computer_key_hash]
      )).rows[0];
      const runnerId = runner.id;
      // The earlier connection can no longer answer what it was asked.
      if (reconnected) await failOpenTasks(client, runnerId);
      await client.query(
        `UPDATE compute_runner_pairings
            SET approved_by = $1, runner_id = $2, pending_secret = $3
          WHERE device_code_hash = $4`,
        [Number(userId), runnerId, JSON.stringify({ runnerToken, rApiToken, reconnected }), pairing.device_code_hash]
      );
      // The first runner a user pairs becomes where their analyses run.
      await client.query(
        `UPDATE users SET default_runner_id = $1 WHERE id = $2 AND default_runner_id IS NULL`,
        [runnerId, Number(userId)]
      );
      const user = await client.query('SELECT default_runner_id FROM users WHERE id = $1', [Number(userId)]);
      return { ...publicRunner(runner, user.rows[0]?.default_runner_id), reconnected };
    });
  }

  // Returns the credentials exactly once. The plaintext secret is erased when
  // it is collected so the database keeps only the token hash.
  async function pollPairing(deviceCode) {
    if (typeof deviceCode !== 'string' || deviceCode.length < 20 || deviceCode.length > 128) {
      throw codedError('INVALID_DEVICE_CODE', 'Unknown pairing request.', 400);
    }
    return withClient(async (client) => {
      const found = await client.query(
        'SELECT * FROM compute_runner_pairings WHERE device_code_hash = $1 FOR UPDATE', [sha256(deviceCode)]);
      const pairing = found.rows[0];
      if (!pairing || pairing.collected_at) throw codedError('INVALID_DEVICE_CODE', 'Unknown pairing request.', 400);
      if (!pairing.runner_id) {
        if (new Date(pairing.expires_at).getTime() < Date.now()) return { status: 'expired' };
        return { status: 'pending' };
      }
      const secret = JSON.parse(pairing.pending_secret);
      const named = await client.query('SELECT name FROM compute_runners WHERE id = $1', [pairing.runner_id]);
      await client.query(
        `UPDATE compute_runner_pairings SET pending_secret = NULL, collected_at = now() WHERE device_code_hash = $1`,
        [pairing.device_code_hash]
      );
      return { status: 'approved', runnerId: pairing.runner_id, name: named.rows[0]?.name || null, reconnected: secret.reconnected === true,
        runnerToken: secret.runnerToken, rApiToken: secret.rApiToken };
    });
  }

  // ── Runner identity ────────────────────────────────────────────────────
  async function authenticateRunner(token, meta = {}) {
    if (typeof token !== 'string' || !token.startsWith(RUNNER_TOKEN_PREFIX) || token.length > 200) return null;
    // A runner that is only identifying itself (its R may not be running yet)
    // is not marked online; asking for work is.
    if (meta.touch === false) {
      const found = await query(
        'SELECT id, owner_user_id, name FROM compute_runners WHERE token_hash = $1 AND revoked_at IS NULL',
        [sha256(token)]
      );
      if (!found.rows[0]) return null;
      return { id: found.rows[0].id, ownerUserId: Number(found.rows[0].owner_user_id), name: found.rows[0].name };
    }
    const { rows } = await query(
      `UPDATE compute_runners
          SET last_seen_at = now(),
              agent_version = COALESCE($2, agent_version),
              r_version = COALESCE($3, r_version),
              platform = COALESCE($4, platform),
              allows_unconfined_r = $5
        WHERE token_hash = $1 AND revoked_at IS NULL
        RETURNING id, owner_user_id, name`,
      [sha256(token), cleanLabel(meta.agentVersion, 40), cleanLabel(meta.rVersion, 40), cleanLabel(meta.platform, 80), meta.unconfinedR === true]
    );
    if (!rows[0]) return null;
    return { id: rows[0].id, ownerUserId: Number(rows[0].owner_user_id), name: rows[0].name };
  }

  // Lets a computer connected before computers kept a key be recognised later.
  // A key already in use by another record of the same person is left alone.
  async function rememberComputer(runner, computerKey) {
    const hash = computerKeyHash(computerKey);
    if (!hash) return;
    await query(
      `UPDATE compute_runners SET computer_key_hash = $2
        WHERE id = $1 AND computer_key_hash IS NULL AND revoked_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM compute_runners o WHERE o.owner_user_id = $3 AND o.computer_key_hash = $2)`,
      [String(runner.id), hash, Number(runner.ownerUserId)]
    );
  }

  async function listRunners(userId) {
    const [runners, user] = await Promise.all([
      query(`SELECT * FROM compute_runners WHERE owner_user_id = $1 AND revoked_at IS NULL ORDER BY created_at`, [Number(userId)]),
      query('SELECT default_runner_id FROM users WHERE id = $1', [Number(userId)]),
    ]);
    const defaultId = user.rows[0]?.default_runner_id || null;
    return runners.rows.map((row) => publicRunner(row, defaultId));
  }

  async function failOpenTasks(client, runnerId) {
    await client.query(
      `UPDATE compute_runner_tasks SET status = 'failed', completed_at = now(),
              result_json = '{"error":{"code":"RUNNER_REVOKED"}}'::jsonb
        WHERE runner_id = $1 AND status IN ('queued', 'delivered')`,
      [String(runnerId)]
    );
  }

  async function revokeRunner(userId, runnerId) {
    return withClient(async (client) => {
      const { rows } = await client.query(
        `UPDATE compute_runners SET revoked_at = now()
          WHERE id = $1 AND owner_user_id = $2 AND revoked_at IS NULL RETURNING id`,
        [String(runnerId), Number(userId)]
      );
      if (!rows[0]) throw codedError('RUNNER_NOT_FOUND', 'Runner not found.', 404);
      await client.query('UPDATE users SET default_runner_id = NULL WHERE id = $1 AND default_runner_id = $2',
        [Number(userId), String(runnerId)]);
      await failOpenTasks(client, runnerId);
      // The computer may never be connected again, so its runs are ended rather
      // than left waiting. Lock first: a result
      // being saved holds the same row, and a run that saved one keeps it.
      const { rows: unfinished } = await client.query(
        `SELECT id FROM jobs WHERE runner_id = $1 AND status IN ('queued', 'running') ORDER BY id FOR UPDATE`,
        [String(runnerId)]
      );
      if (unfinished.length) {
        await client.query(
          `UPDATE jobs j SET status = 'failed', error_json = $2, last_worker_error = $2,
                  logs_json = (COALESCE(logs_json::jsonb, '[]'::jsonb) || $3::jsonb)::text,
                  completed_at = now(), updated_at = now(), claim_token = NULL, lease_expires_at = NULL
            WHERE j.id = ANY($1::text[]) AND j.result_analysis_object_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM job_artifacts a WHERE a.job_id = j.id)`,
          [unfinished.map((row) => row.id), JSON.stringify(DISCONNECTED_JOB_ERROR),
            JSON.stringify([{ ts: new Date().toISOString(), level: 'error', message: DISCONNECTED_JOB_ERROR.message }])]
        );
      }
      return true;
    });
  }

  async function setDefaultRunner(userId, runnerId) {
    if (runnerId === null) {
      await query('UPDATE users SET default_runner_id = NULL WHERE id = $1', [Number(userId)]);
      return null;
    }
    const { rows } = await query(
      `UPDATE users SET default_runner_id = r.id
         FROM compute_runners r
        WHERE users.id = $1 AND r.id = $2 AND r.owner_user_id = $1 AND r.revoked_at IS NULL
        RETURNING r.id`,
      [Number(userId), String(runnerId)]
    );
    if (!rows[0]) throw codedError('RUNNER_NOT_FOUND', 'Runner not found.', 404);
    return rows[0].id;
  }

  async function getDefaultRunnerForUser(userId) {
    const { rows } = await query(
      `SELECT r.id, r.name, r.last_seen_at FROM users u
         JOIN compute_runners r ON r.id = u.default_runner_id AND r.revoked_at IS NULL
        WHERE u.id = $1`,
      [Number(userId)]
    );
    if (!rows[0]) return null;
    const lastSeen = rows[0].last_seen_at ? new Date(rows[0].last_seen_at).getTime() : 0;
    return { id: rows[0].id, name: rows[0].name || null, online: Date.now() - lastSeen < ONLINE_WINDOW_MS };
  }

  async function getRunnerName(runnerId) {
    const { rows } = await query('SELECT name FROM compute_runners WHERE id = $1', [String(runnerId)]);
    return rows[0] ? rows[0].name : null;
  }

  async function getRunnerApiToken(runnerId) {
    const { rows } = await query(
      'SELECT r_api_token FROM compute_runners WHERE id = $1 AND revoked_at IS NULL', [String(runnerId)]);
    return rows[0] ? rows[0].r_api_token : null;
  }

  async function listActiveRunnerIds() {
    const { rows } = await query(
      `SELECT id FROM compute_runners
        WHERE revoked_at IS NULL AND last_seen_at > now() - ($1::int * interval '1 millisecond')`,
      [ONLINE_WINDOW_MS]
    );
    return rows.map((row) => row.id);
  }

  // A runner may download a server-held file only when its owner can still
  // read the project the file belongs to.
  async function runnerMayReadProjectKey(runner, projectId) {
    const { rows } = await query(
      'SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2',
      [String(projectId), Number(runner.ownerUserId)]
    );
    return Boolean(rows[0]);
  }

  // ── Task queue ─────────────────────────────────────────────────────────
  async function enqueueTask(runnerId, kind, payload, { timeoutMs = 60000 } = {}) {
    if (!TASK_KINDS.has(kind)) throw codedError('INVALID_RUNNER_TASK', 'Unsupported runner task.');
    const bounded = Math.max(1000, Math.min(Number(timeoutMs) || 60000, MAX_TASK_TIMEOUT_MS));
    const id = `rtask_${crypto.randomBytes(12).toString('hex')}`;
    await query(
      `INSERT INTO compute_runner_tasks (id, runner_id, kind, payload_json, deadline_at)
       VALUES ($1, $2, $3, $4, now() + ($5::int * interval '1 millisecond'))`,
      [id, String(runnerId), kind, JSON.stringify(payload), bounded]
    );
    events.emit(`queued:${runnerId}`);
    return id;
  }

  async function claimTask(runnerId) {
    const { rows } = await query(
      `UPDATE compute_runner_tasks t SET status = 'delivered', delivered_at = now()
        WHERE t.id = (
          SELECT id FROM compute_runner_tasks
           WHERE runner_id = $1 AND status = 'queued' AND deadline_at > now()
           ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING t.id, t.kind, t.payload_json,
                  GREATEST(0, EXTRACT(EPOCH FROM (t.deadline_at - now())) * 1000)::bigint AS remaining_ms`,
      [String(runnerId)]
    );
    if (!rows[0]) return null;
    return { id: rows[0].id, kind: rows[0].kind, payload: rows[0].payload_json, timeoutMs: Number(rows[0].remaining_ms) };
  }

  // Long-poll: resolves with a task as soon as one is queued, or null after waitMs.
  async function waitForTask(runnerId, waitMs, { signal } = {}) {
    const until = Date.now() + Math.max(0, Math.min(Number(waitMs) || 0, 30000));
    for (;;) {
      const task = await claimTask(runnerId);
      if (task) return task;
      const remaining = until - Date.now();
      if (remaining <= 0 || closing || (signal && signal.aborted)) return null;
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          events.off(`queued:${runnerId}`, done);
          events.off('closing', done);
          if (signal) signal.removeEventListener('abort', done);
          resolve();
        };
        // The wake-up event covers tasks created in this process; the timer
        // covers tasks created by a separate worker process.
        const timer = setTimeout(done, Math.min(remaining, 1000));
        events.on(`queued:${runnerId}`, done);
        events.on('closing', done);
        if (signal) signal.addEventListener('abort', done);
      });
    }
  }

  // The upload a runner may make: only to the key of an upload task the server
  // asked it for and that is still open.
  async function getOpenUploadTask(runnerId, taskId) {
    const { rows } = await query(
      `SELECT payload_json FROM compute_runner_tasks
        WHERE id = $1 AND runner_id = $2 AND kind = 'storage.upload' AND status = 'delivered' AND deadline_at > now()`,
      [String(taskId), String(runnerId)]
    );
    if (!rows[0]) return null;
    const payload = typeof rows[0].payload_json === 'string' ? JSON.parse(rows[0].payload_json) : rows[0].payload_json;
    return payload && typeof payload.key === 'string' ? payload : null;
  }

  async function completeTask(runnerId, taskId, result) {
    const ok = result && result.ok === true;
    const stored = ok ? { ok: true, value: result.value ?? null } : {
      ok: false,
      error: {
        code: cleanLabel(result?.error?.code, 64) || 'RUNNER_TASK_FAILED',
        message: cleanLabel(result?.error?.message, 400) || 'The runner could not complete the task.',
        // R's last console lines for a failed method run, kept for the job log.
        ...(typeof result?.error?.consoleTail === 'string' ? { consoleTail: result.error.consoleTail.slice(-4000) } : {}),
      },
    };
    const { rows } = await query(
      `UPDATE compute_runner_tasks SET status = $3, result_json = $4, completed_at = now()
        WHERE id = $1 AND runner_id = $2 AND status = 'delivered' RETURNING id`,
      [String(taskId), String(runnerId), ok ? 'done' : 'failed', JSON.stringify(stored)]
    );
    if (!rows[0]) throw codedError('RUNNER_TASK_NOT_FOUND', 'Task not found or already finished.', 404);
    events.emit(`done:${taskId}`);
    return true;
  }

  async function readTaskResult(taskId) {
    const { rows } = await query(
      `SELECT status, result_json, deadline_at < now() AS past_deadline FROM compute_runner_tasks WHERE id = $1`,
      [String(taskId)]
    );
    return rows[0] || null;
  }

  async function expireTask(taskId) {
    await query(
      `UPDATE compute_runner_tasks SET status = 'expired', completed_at = now()
        WHERE id = $1 AND status IN ('queued', 'delivered')`,
      [String(taskId)]
    );
  }

  // Waits for a task's result. Rejects with RUNNER_TIMEOUT once the deadline
  // passes, after marking the task expired so a late answer is discarded.
  async function awaitTaskResult(taskId, timeoutMs) {
    const until = Date.now() + Math.max(1000, Number(timeoutMs) || 60000);
    for (;;) {
      const row = await readTaskResult(taskId);
      if (!row) throw codedError('RUNNER_TASK_NOT_FOUND', 'Runner task disappeared.');
      if (row.status === 'done' || row.status === 'failed') return row.result_json;
      if (row.status === 'expired' || Date.now() >= until) {
        await expireTask(taskId);
        throw codedError('RUNNER_TIMEOUT', 'The compute runner did not answer in time.');
      }
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); events.off(`done:${taskId}`, done); resolve(); };
        const timer = setTimeout(done, Math.min(500, Math.max(10, until - Date.now())));
        events.on(`done:${taskId}`, done);
      });
    }
  }

  // Ends pending long-polls so a draining web server is not held open by
  // runners that would otherwise keep a request in flight at all times.
  function closeWaits() {
    closing = true;
    events.emit('closing');
  }

  async function pruneTasks() {
    await query(
      `UPDATE compute_runner_tasks SET status = 'expired', completed_at = now()
        WHERE status IN ('queued', 'delivered') AND deadline_at < now()`
    );
    await query(`DELETE FROM compute_runner_tasks WHERE completed_at < now() - interval '1 day'`);
  }

  return {
    startPairing,
    approvePairing,
    pollPairing,
    authenticateRunner,
    rememberComputer,
    listRunners,
    revokeRunner,
    setDefaultRunner,
    getDefaultRunnerForUser,
    getRunnerName,
    getOpenUploadTask,
    getRunnerApiToken,
    listActiveRunnerIds,
    runnerMayReadProjectKey,
    enqueueTask,
    claimTask,
    waitForTask,
    completeTask,
    awaitTaskResult,
    pruneTasks,
    closeWaits,
  };
}

module.exports = {
  createRunnerStore,
  normalizeUserCode,
  RUNNER_TOKEN_PREFIX,
  ONLINE_WINDOW_MS,
};
