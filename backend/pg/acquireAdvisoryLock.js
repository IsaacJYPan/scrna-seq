'use strict';

// A replacement web process may start before the old process finishes draining.
// It must remain unavailable until it owns the lock, and fail after a bounded wait.
async function acquireAdvisoryLock(client, keys, options = {}) {
  const now = options.now || Date.now;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const waitMs = options.waitMs ?? 60000;
  const deadline = now() + waitMs;
  let announced = false;
  while (true) {
    const result = await client.query('SELECT pg_try_advisory_lock($1, $2) AS acquired', keys);
    if (result.rows[0]?.acquired === true) return true;
    if (now() >= deadline) return false;
    if (!announced) { options.onWait?.(); announced = true; }
    await sleep(Math.min(250, Math.max(0, deadline - now())));
  }
}

module.exports = { acquireAdvisoryLock };
