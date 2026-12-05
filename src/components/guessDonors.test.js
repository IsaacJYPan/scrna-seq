import { describe, expect, it } from 'vitest';
import { donorFromName, guessDonors } from './guessDonors';

const row = (datasetId, sampleName, conditionName, extra = {}) => ({ datasetId, sampleName, conditionName, donorCode: '', ...extra });

describe('guessDonors', () => {
  it('reads donor codes from common sample names', () => {
    expect(donorFromName('kang_stim_donor1015')).toBe('donor1015');
    expect(donorFromName('Patient-7 baseline')).toBe('patient7');
    expect(donorFromName('ctrl_d3')).toBeNull();
    expect(donorFromName('sample_12')).toBeNull();
  });

  it('suggests donors when the same donors appear in each condition', () => {
    const guess = guessDonors([
      row('a', 'kang_stim_donor1015', 'IFN-beta'), row('b', 'kang_stim_donor101', 'IFN-beta'),
      row('c', 'kang_ctrl_donor1015', 'control'), row('d', 'kang_ctrl_donor101', 'control'),
    ]);
    expect(Object.fromEntries(guess)).toEqual({ a: 'donor1015', b: 'donor101', c: 'donor1015', d: 'donor101' });
  });

  it('stays quiet when donors differ by condition, a name has no donor, or donors are already set', () => {
    expect(guessDonors([
      row('a', 'donor1', 'x'), row('b', 'donor2', 'x'), row('c', 'donor3', 'y'), row('d', 'donor4', 'y'),
    ])).toBeNull();
    expect(guessDonors([
      row('a', 'donor1', 'x'), row('b', 'donor2', 'x'), row('c', 'donor1', 'y'), row('d', 'ctrl', 'y'),
    ])).toBeNull();
    expect(guessDonors([
      row('a', 'donor1', 'x', { donorCode: 'D1' }), row('b', 'donor2', 'x'), row('c', 'donor1', 'y'), row('d', 'donor2', 'y'),
    ])).toBeNull();
  });
});
