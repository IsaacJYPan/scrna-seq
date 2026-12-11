import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeCacheKey } from './provenance';

describe('provenance.js logic', () => {
  it('generates a deterministic fallback cache key', async () => {
    const key = await makeCacheKey('RunUMAP', { dims: 10 }, 'v1', ['parent-id']);
    expect(key).toBe('RunUMAP-{"dims":10}-v1-["parent-id"]');
  });
});

describe('result cache size', () => {
  afterEach(() => { delete window.electronAPI; vi.resetModules(); });

  it('caches small results and skips ones larger than the server accepts', async () => {
    window.electronAPI = { setCachedResult: vi.fn(async () => ({ success: true })) };
    vi.resetModules();
    const { setCachedResult, MAX_CACHED_RESULT_BYTES } = await import('./provenance');
    expect(await setCachedResult('small', 'prov_1', { clusters: [1, 2, 3] })).toBe(true);
    const big = { coords: 'x'.repeat(MAX_CACHED_RESULT_BYTES + 1) };
    expect(await setCachedResult('big', 'prov_2', big)).toBe(false);
    expect(window.electronAPI.setCachedResult).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.setCachedResult).toHaveBeenCalledWith('small', 'prov_1', { clusters: [1, 2, 3] });
  });
});
