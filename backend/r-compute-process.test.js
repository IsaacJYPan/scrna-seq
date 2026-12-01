import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';

const { startOwnedComputeR, RESTART_DELAYS_MS } = require('./rComputeProcess');
const { silentLogger } = require('./_test-helpers');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.pid = Math.floor(Math.random() * 10000);
  child.kill = vi.fn(() => { child.exitCode = 0; child.emit('exit', 0, null); return true; });
  return child;
}

describe('owned background-job R process', () => {
  it('runs plumber with only the R child environment and restarts it with back-off after a crash', async () => {
    const spawned = [];
    const timers = [];
    const owned = startOwnedComputeR({
      env: { PATH: '/usr/bin', SESSION_SECRET: 'never-pass-this', DATABASE_URL: 'postgres://x' },
      token: 't'.repeat(64), port: 8100, storageRoot: '/tmp/storage', logger: silentLogger(),
      spawn: (command, args, options) => { const child = fakeChild(); spawned.push({ command, args, options, child }); return child; },
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
    });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].args[0]).toMatch(/r-backend[\\/]run\.R$/);
    expect(spawned[0].options.env).toMatchObject({ PLUMBER_PORT: '8100', API_TOKEN: 't'.repeat(64) });
    expect(spawned[0].options.env.SESSION_SECRET).toBeUndefined();
    expect(spawned[0].options.env.DATABASE_URL).toBeUndefined();

    spawned[0].child.emit('exit', 137, null);
    expect(timers.map((t) => t.ms)).toEqual([RESTART_DELAYS_MS[0]]);
    timers[0].fn();
    expect(spawned).toHaveLength(2);
    spawned[1].child.emit('exit', 1, null);
    expect(timers[1].ms).toBe(RESTART_DELAYS_MS[1]);

    timers[1].fn();
    await owned.stop();
    expect(spawned[2].child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(timers).toHaveLength(2);
  });
});
