'use strict';

// One LISTEN connection per process that wakes job worker loops when the
// jobs table says there is work (migration 0016). Without it, or while it is
// reconnecting, workers fall back to their normal polling, so a lost
// notification only delays a job. Payloads are empty: nothing about a job is
// sent over the channel.

const CHANNEL = 'cairn_job_queue';

function createJobNotifications({ connect, logger = console, retryMinMs = 1000, retryMaxMs = 30000 } = {}) {
  if (typeof connect !== 'function') throw new Error('createJobNotifications needs connect().');
  const subscribers = new Set();
  let client = null;
  let listening = false;
  let stopped = false;
  let retryMs = retryMinMs;
  let retryTimer = null;
  let started = false;

  const notify = () => {
    for (const fn of [...subscribers]) {
      try { fn(); } catch { /* a subscriber's error must not stop the others */ }
    }
  };

  function scheduleReconnect() {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; void open(); }, retryMs);
    retryTimer.unref?.();
    retryMs = Math.min(retryMs * 2, retryMaxMs);
  }

  function dropClient() {
    const old = client;
    client = null;
    listening = false;
    if (old) {
      old.removeAllListeners?.('notification');
      old.end?.().catch?.(() => {});
    }
  }

  async function open() {
    if (stopped) return;
    let next = null;
    try {
      next = await connect();
      next.on('error', () => { if (client === next) { dropClient(); scheduleReconnect(); } });
      next.on('end', () => { if (client === next) { dropClient(); scheduleReconnect(); } });
      next.on('notification', (message) => { if (message.channel === CHANNEL) notify(); });
      await next.query(`LISTEN ${CHANNEL}`);
      if (stopped) { await next.end().catch(() => {}); return; }
      client = next;
      listening = true;
      retryMs = retryMinMs;
      // Anything queued while we were not listening is found by this check.
      notify();
    } catch (error) {
      if (next) next.end?.().catch?.(() => {});
      logger.warn?.(`[jobs] Job notifications unavailable (${error && error.code ? String(error.code).replace(/[^A-Z0-9_]/gi, '').slice(0, 40) : 'CONNECT_FAILED'}); workers poll instead.`);
      scheduleReconnect();
    }
  }

  return {
    start() {
      if (started) return;
      started = true;
      void open();
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    listening: () => listening,
    async stop() {
      stopped = true;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      const old = client;
      client = null;
      listening = false;
      if (old) await old.end().catch(() => {});
    },
  };
}

// The shared instance for this process, connected with the app's database
// settings. Created lazily so importing this file opens no connection.
let shared = null;
function sharedJobNotifications() {
  if (!shared) {
    const { Client } = require('pg');
    const config = require('../config');
    shared = createJobNotifications({
      connect: async () => {
        const client = new Client(config.postgresConfig());
        await client.connect();
        return client;
      },
    });
  }
  return shared;
}

module.exports = { CHANNEL, createJobNotifications, sharedJobNotifications };
