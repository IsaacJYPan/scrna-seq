import { describe, expect, it } from 'vitest';
import { latestVersions } from './latestVersions';

describe('latestVersions', () => {
  const upload = { id: 'u' };
  const run = { id: 'r', parentObjId: 'u' };
  const saved = { id: 's', parentObjId: 'r' };

  it('lists only the tip of a line of saved versions', () => {
    expect(latestVersions([upload, run, saved]).map(o => o.id)).toEqual(['s']);
  });

  it('lists each branch when two versions continue the same one', () => {
    const other = { id: 'b', parentObjId: 'r' };
    expect(latestVersions([upload, run, saved, other]).map(o => o.id)).toEqual(['s', 'b']);
  });

  it('keeps the version a subset was cut from, and the selected older version', () => {
    const subset = { id: 'x', parentObjId: 's', isSubset: true };
    expect(latestVersions([upload, run, saved, subset], ['u']).map(o => o.id)).toEqual(['u', 's', 'x']);
  });

  it('leaves out R console output and keeps the analysis the script was run on', () => {
    const output = { id: 'o', parentObjId: 's', hasSavedVersion: false, metadata: { analysisKind: 'expert_r' } };
    expect(latestVersions([upload, run, saved, output]).map(o => o.id)).toEqual(['s']);
  });

  it('lists a version an R script saved as an analysis', () => {
    const kept = { id: 'k', parentObjId: 's', hasSavedVersion: true, metadata: { analysisKind: 'expert_r' } };
    expect(latestVersions([upload, run, saved, kept]).map(o => o.id)).toEqual(['k']);
  });
});
