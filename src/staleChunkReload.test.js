import { describe, expect, it, vi } from 'vitest';
import { isStaleChunkError, reloadForNewBuild } from './staleChunkReload';

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v) };
}

describe('stale chunk reload', () => {
  it('recognises missing-chunk errors from each browser', () => {
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/A.js'))).toBe(true);
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isStaleChunkError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('reloads once and then stops to avoid a loop', () => {
    const storage = memoryStorage();
    const location = { reload: vi.fn() };
    expect(reloadForNewBuild({ storage, location, now: 1000 })).toBe(true);
    expect(reloadForNewBuild({ storage, location, now: 5000 })).toBe(false);
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(reloadForNewBuild({ storage, location, now: 120000 })).toBe(true);
  });
});
