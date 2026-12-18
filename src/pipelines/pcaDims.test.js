import { describe, expect, it } from 'vitest';
import { effectivePcaDims, suggestPcaDims } from './pcaDims';

describe('PCA component choice', () => {
  it('suggests where the variance curve flattens, within 5 to 50', () => {
    const elbow = [10, 7, 5, 4, 3.5, 3, 2.6, 2.4, 2.3, 2.2, ...Array.from({ length: 40 }, (_, i) => 2.1 - i * 0.005)];
    expect(suggestPcaDims(elbow)).toBe(11);
    expect(suggestPcaDims([5, 4, 3])).toBeNull();
  });

  it('uses a step override, else the PCA choice, else the fallback', () => {
    expect(effectivePcaDims({ override: 20, pcaDims: 12, fallback: 15 })).toBe(20);
    expect(effectivePcaDims({ override: '', pcaDims: 12, fallback: 15 })).toBe(12);
    expect(effectivePcaDims({ override: '', pcaDims: 200, fallback: 15 })).toBe(15);
  });
});
