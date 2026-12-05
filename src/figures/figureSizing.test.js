import { describe, expect, it } from 'vitest';
import { inToMm, mmToIn, presetSize, previewResolution, suggestedHeight } from './figureSizing';

describe('figure sizing', () => {
  it('fits a dot plot to its genes and groups instead of a fixed page', () => {
    const small = presetSize('auto', 'DotPlot', { features: ['A', 'B'], groups: 3 });
    const large = presetSize('auto', 'DotPlot', { features: Array.from({ length: 20 }, (_, i) => `G${i}`), groups: 20 });
    expect(small.width).toBeLessThan(4);
    expect(small.height).toBeLessThan(4);
    expect(large.width).toBeGreaterThan(small.width * 2);
    expect(large.height).toBeGreaterThan(small.height * 1.5);
  });

  it('lets a journal dot plot be shorter, since its legends use smaller text', () => {
    const fit = presetSize('auto', 'DotPlot', { features: ['A', 'B', 'C'], groups: 2 });
    const single = presetSize('single', 'DotPlot', { features: ['A', 'B', 'C'], groups: 2 });
    expect(single.height).toBeLessThan(fit.height);
    expect(single.height).toBeGreaterThanOrEqual(2.6);
  });

  it('keeps journal widths and fits the height to the content', () => {
    const single = presetSize('single', 'UMAP', {});
    expect(inToMm(single.width)).toBe(89);
    expect(single.height).toBeCloseTo(single.width - 1.3, 1);
    expect(presetSize('custom', 'UMAP', {})).toBeNull();
    expect(mmToIn(183)).toBeCloseTo(7.2, 1);
  });

  it('stacks feature panels in rows', () => {
    const one = suggestedHeight('FeaturePlot', 6, { features: ['A'] });
    const six = suggestedHeight('FeaturePlot', 6, { features: ['A', 'B', 'C', 'D', 'E', 'F'] });
    expect(six).toBeGreaterThan(one / 3);
    expect(suggestedHeight('FeaturePlot', 6, { features: ['A', 'B', 'C', 'D', 'E', 'F'], ncol: 2 })).toBeGreaterThan(six);
  });

  it('lowers preview resolution for large figures', () => {
    expect(previewResolution(3.5, 3)).toBe(150);
    expect(previewResolution(12, 12)).toBe(91);
  });
});

describe('violin sizing', () => {
  it('widens with groups and keeps a fixed row height', () => {
    const few = presetSize('auto', 'Violin', { features: ['A'], groups: 2 });
    const many = presetSize('auto', 'Violin', { features: ['A'], groups: 12 });
    expect(few.width).toBeLessThan(many.width);
    expect(few.height).toBeCloseTo(2.2);
    const twoRows = presetSize('auto', 'Violin', { features: ['A', 'B', 'C', 'D'], groups: 2, ncol: 2 });
    expect(twoRows.height).toBeCloseTo(4.4);
  });
});
