import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import displayNameModule from './analysisDisplayName.js';

const { analysisBaseName, derivedAnalysisDisplayName, savedVersionDisplayName } = displayNameModule;

describe('analysis display names', () => {
  it('normalizes generated prefixes and version suffixes', () => {
    expect(analysisBaseName('Saved Fork of PBMC · Branch 2026-08-19 23:52Z')).toBe('PBMC');
  });

  it('treats the canonical zone-less database timestamp as UTC', () => {
    expect(derivedAnalysisDisplayName('PBMC', 'saved', '2026-08-19 23:52:40'))
      .toBe('PBMC · Saved 2026-08-19 23:52Z');
  });

  it('does not shift the canonical database timestamp on a non-UTC host', () => {
    const modulePath = path.resolve(process.cwd(), 'backend', 'analysisDisplayName.js');
    const output = execFileSync(process.execPath, [
      '-e',
      `const { derivedAnalysisDisplayName } = require(${JSON.stringify(modulePath)}); process.stdout.write(derivedAnalysisDisplayName('PBMC', 'saved', '2026-08-19 23:52:40'));`,
    ], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'America/Los_Angeles' },
    });

    expect(output).toBe('PBMC · Saved 2026-08-19 23:52Z');
  });

  it('names a saved version for its current clustering, without a time stamp', () => {
    expect(savedVersionDisplayName('4 samples · clusters (resolution 0.8) · Saved 2026-12-05 14:36Z', { resolution: 0.5 }))
      .toBe('4 samples · clusters (resolution 0.5)');
    expect(savedVersionDisplayName('PBMC', {})).toBe('PBMC');
  });

  it('names a saved version for the steps its data has been through', () => {
    const clustered = 'pbmc_ctrl.h5 · clusters (resolution 0.8)';
    expect(savedVersionDisplayName(clustered, { stage: 'qc' })).toBe('pbmc_ctrl.h5 · QC filtered');
    expect(savedVersionDisplayName(clustered, { stage: 'normalize' })).toBe('pbmc_ctrl.h5 · normalized');
    expect(savedVersionDisplayName(clustered, { stage: 'pca' })).toBe('pbmc_ctrl.h5 · PCA');
    expect(savedVersionDisplayName(clustered, { stage: 'cluster', resolution: 0.5 })).toBe('pbmc_ctrl.h5 · clusters (resolution 0.5)');
    expect(savedVersionDisplayName('pbmc_ctrl.h5 · PCA', { stage: 'cluster', resolution: 1.2 })).toBe('pbmc_ctrl.h5 · clusters (resolution 1.2)');
    // A name the person chose is left alone.
    expect(savedVersionDisplayName('My T cells', { stage: 'qc' })).toBe('My T cells');
  });
});
