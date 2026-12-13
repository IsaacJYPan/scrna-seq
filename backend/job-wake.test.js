import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { EventEmitter } = require('events');
const { createJobWorker } = require('./jobWorker');
const { createJobNotifications, CHANNEL } = require('./pg/jobNotifications');

afterEach(() => { vi.useRealTimers(); });

function idleDb() {
  return {
    claims: 0,
    async reapExpiredJobs() { return 0; },
    async claimNextJob() { this.claims += 1; return null; },
  };
}

function fakeWake(listening = true) {
  const subs = new Set();
  return {
    listening: () => listening,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    fire() { for (const fn of subs) fn(); },
    count: () => subs.size,
  };
}

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const advance = async (ms) => { await vi.advanceTimersByTimeAsync(ms); await flush(); };

it('backs off while idle when notifications are listening, and a notification wakes it at once', async () => {
  vi.useFakeTimers();
  const db = idleDb();
  const wake = fakeWake(true);
  const worker = createJobWorker({ db, wakeSource: wake, pollIntervalMs: 1000, idlePollMaxMs: 8000, logger: {} });
  worker.start();
  await advance(0);
  expect(db.claims).toBe(1);
  // Delays double from 1 s: 2, 4, 8, 8 s.
  await advance(2000); expect(db.claims).toBe(2);
  await advance(4000); expect(db.claims).toBe(3);
  await advance(8000); expect(db.claims).toBe(4);
  await advance(7000); expect(db.claims).toBe(4);
  wake.fire();
  await advance(0);
  expect(db.claims).toBe(5);
  await worker.stop();
  expect(wake.count()).toBe(0);
});

it('polls at the normal rate without a listening wake source', async () => {
  vi.useFakeTimers();
  const db = idleDb();
  const worker = createJobWorker({ db, wakeSource: fakeWake(false), pollIntervalMs: 1000, logger: {} });
  worker.start();
  await advance(0);
  await advance(5000);
  expect(db.claims).toBe(6);
  await worker.stop();
  const plain = idleDb();
  const second = createJobWorker({ db: plain, pollIntervalMs: 1000, logger: {} });
  second.start();
  await advance(0);
  await advance(3000);
  expect(plain.claims).toBe(4);
  await second.stop();
});

function fakeClient() {
  const client = new EventEmitter();
  client.queries = [];
  client.query = async (text) => { client.queries.push(text); };
  client.end = vi.fn(async () => {});
  return client;
}

it('listens on the job channel, wakes subscribers and reconnects after an error', async () => {
  vi.useFakeTimers();
  const clients = [];
  const notifications = createJobNotifications({
    connect: async () => { const c = fakeClient(); clients.push(c); return c; },
    logger: {}, retryMinMs: 1000,
  });
  const woken = vi.fn();
  notifications.subscribe(woken);
  notifications.start();
  await flush();
  expect(clients[0].queries).toEqual([`LISTEN ${CHANNEL}`]);
  expect(notifications.listening()).toBe(true);
  expect(woken).toHaveBeenCalledTimes(1); // catch-up check after connecting
  clients[0].emit('notification', { channel: CHANNEL, payload: '' });
  clients[0].emit('notification', { channel: 'other', payload: '' });
  expect(woken).toHaveBeenCalledTimes(2);
  clients[0].emit('error', new Error('connection lost'));
  expect(notifications.listening()).toBe(false);
  await advance(1000);
  expect(clients).toHaveLength(2);
  expect(notifications.listening()).toBe(true);
  await notifications.stop();
  expect(clients[1].end).toHaveBeenCalled();
});

it('keeps retrying when the database cannot be reached', async () => {
  vi.useFakeTimers();
  let attempts = 0;
  const notifications = createJobNotifications({
    connect: async () => { attempts += 1; throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); },
    logger: { warn: () => {} }, retryMinMs: 1000, retryMaxMs: 4000,
  });
  notifications.start();
  await flush();
  expect(attempts).toBe(1);
  await advance(1000); expect(attempts).toBe(2);
  await advance(2000); expect(attempts).toBe(3);
  await advance(4000); expect(attempts).toBe(4);
  expect(notifications.listening()).toBe(false);
  await notifications.stop();
});
