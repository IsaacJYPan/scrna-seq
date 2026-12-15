import { describe, it, expect, vi } from 'vitest';
import lockModule from './acquireAdvisoryLock.js';
const { acquireAdvisoryLock } = lockModule;

describe('bounded advisory lock handover', () => {
  it('waits without proceeding until the old owner releases the lock', async () => {
    let clock = 0;
    const client = { query: vi.fn().mockResolvedValueOnce({ rows: [{ acquired: false }] })
      .mockResolvedValueOnce({ rows: [{ acquired: true }] }) };
    expect(await acquireAdvisoryLock(client, [1, 2], {
      now: () => clock, sleep: async (ms) => { clock += ms; }, waitMs: 1000,
    })).toBe(true);
    expect(clock).toBe(250);
    expect(client.query).toHaveBeenCalledTimes(2);
  });
  it('fails closed at the deadline when the owner remains alive', async () => {
    let clock = 0;
    const client = { query: vi.fn().mockResolvedValue({ rows: [{ acquired: false }] }) };
    expect(await acquireAdvisoryLock(client, [1, 2], {
      now: () => clock, sleep: async (ms) => { clock += ms; }, waitMs: 400,
    })).toBe(false);
    expect(clock).toBe(400);
  });
  it('propagates connection errors instead of retrying an invalid session', async () => {
    const client = { query: vi.fn().mockRejectedValue(new Error('connection lost')) };
    await expect(acquireAdvisoryLock(client, [1, 2])).rejects.toThrow('connection lost');
    expect(client.query).toHaveBeenCalledTimes(1);
  });
});
