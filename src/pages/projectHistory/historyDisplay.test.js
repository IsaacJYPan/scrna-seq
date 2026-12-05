import { describe, expect, it } from 'vitest';
import { isRoutineVersionJob } from './historyDisplay';

describe('isRoutineVersionJob', () => {
  it('treats finished or running saves and restores as version bookkeeping', () => {
    expect(isRoutineVersionJob({ jobType: 'checkpoint.save.v1', status: 'completed' })).toBe(true);
    expect(isRoutineVersionJob({ jobType: 'checkpoint.load.v1', status: 'running' })).toBe(true);
  });

  it('keeps failed saves and analysis runs in the main list', () => {
    expect(isRoutineVersionJob({ jobType: 'checkpoint.save.v1', status: 'failed' })).toBe(false);
    expect(isRoutineVersionJob({ jobType: 'condition.pseudobulk_de.v1', status: 'completed' })).toBe(false);
    expect(isRoutineVersionJob(null)).toBe(false);
  });
});

describe('isVersionArtifact', async () => {
  const { isVersionArtifact } = await import('./historyDisplay');
  it('groups save and restore records with version history', () => {
    expect(isVersionArtifact({ artifactType: 'checkpoint_load' })).toBe(true);
    expect(isVersionArtifact({ artifactType: 'checkpoint', jobId: 'j1' }, new Set(['j1']))).toBe(true);
    expect(isVersionArtifact({ artifactType: 'condition_de_results', jobId: 'j2' }, new Set(['j1']))).toBe(false);
  });
});
