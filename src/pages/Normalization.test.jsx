import { describe, expect, it } from 'vitest';
import { savedNormalizationText } from './Normalization';

describe('savedNormalizationText', () => {
  it('names the saved method and gene count', () => {
    expect(savedNormalizationText({ method: 'LogNormalize', nVariable: 2000 }))
      .toBe('This dataset is already normalized with log normalize, keeping the 2,000 genes that vary most.');
    expect(savedNormalizationText({ method: 'SCTransform', nVariable: null }))
      .toBe('This dataset is already normalized with SCTransform.');
  });

  it('falls back when the server did not report the settings', () => {
    expect(savedNormalizationText(null)).toBe('This dataset is already normalized.');
  });
});
