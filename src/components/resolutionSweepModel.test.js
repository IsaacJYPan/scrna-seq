import { describe, expect, it } from 'vitest';
import { describeSweepChanges, parseResolutionList } from './resolutionSweepModel';

describe('parseResolutionList', () => {
  it('sorts and deduplicates resolutions', () => {
    expect(parseResolutionList('1.2, 0.4, 0.4')).toEqual({ values: [0.4, 1.2] });
  });
  it('explains bad input', () => {
    expect(parseResolutionList('0.4, abc').error).toMatch(/numbers/);
    expect(parseResolutionList('0.4').error).toMatch(/at least two/);
    expect(parseResolutionList('0.4, 9').error).toMatch(/between/);
  });
});

describe('describeSweepChanges', () => {
  it('reports splits and reshuffles between neighbouring resolutions', () => {
    const [step] = describeSweepChanges({ flows: [{
      from_resolution: 0.4, to_resolution: 0.8,
      links: [
        { from: '0', to: '0', cells: 80 }, { from: '0', to: '3', cells: 40 },
        { from: '1', to: '1', cells: 60 }, { from: '2', to: '1', cells: 10 },
      ],
    }] });
    expect(step.splits).toEqual([{ from: '0', into: [{ id: '0', cells: 80 }, { id: '3', cells: 40 }] }]);
    expect(step.merges).toEqual([{ to: '1', from: ['1', '2'] }]);
  });
});
