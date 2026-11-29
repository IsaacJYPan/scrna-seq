import { describe, expect, it } from 'vitest';
import { clusterPalette } from './clusterColors';

describe('clusterPalette', () => {
  it('matches the ggplot2 hue palette Seurat uses', () => {
    // scales::hue_pal()(2) and (3) in R.
    expect(clusterPalette(2)).toEqual(['#f8766d', '#00bfc4']);
    expect(clusterPalette(3)).toEqual(['#f8766d', '#00ba38', '#619cff']);
  });

  it('gives every cluster its own colour, however many there are', () => {
    const colours = clusterPalette(21);
    expect(colours).toHaveLength(21);
    expect(new Set(colours).size).toBe(21);
  });
});
