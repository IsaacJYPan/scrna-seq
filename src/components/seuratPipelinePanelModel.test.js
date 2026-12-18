import { describe, expect, it } from 'vitest';
import { defaultSampleName, multiSampleNextStep } from './seuratPipelinePanelModel';

describe('multi-sample input', () => {
  it('names a sample after its own part of a GEO or Cell Ranger file name', () => {
    expect(defaultSampleName({ originalFilename: 'GSM4475049_C52_filtered_feature_bc_matrix.h5' })).toBe('C52');
    expect(defaultSampleName({ originalFilename: 'donor3.raw_feature_bc_matrix.h5' })).toBe('donor3');
    expect(defaultSampleName({ originalFilename: 'filtered_feature_bc_matrix.h5' })).toBe('sample');
    expect(defaultSampleName({ originalFilename: 'pbmc_ctrl.h5' })).toBe('pbmc_ctrl');
  });

  it('says what is left to fill in, starting with conditions once names are fine', () => {
    const rows = [
      { sampleName: 'C51', conditionName: 'healthy' },
      { sampleName: 'C52', conditionName: '' },
      { sampleName: 'C141', conditionName: '' },
    ];
    expect(multiSampleNextStep(rows, { max: 16 })).toBe('Next: choose a condition for C52, C141.');
    expect(multiSampleNextStep([rows[0]], { max: 16 })).toBe('Add at least one more sample file.');
    expect(multiSampleNextStep([rows[0], { sampleName: 'c51', conditionName: 'x' }], { max: 16 })).toBe('Give each sample a different name.');
    expect(multiSampleNextStep(rows.map(row => ({ ...row, conditionName: 'healthy' })), { max: 16 })).toBe('Assign at least two different conditions.');
  });
});
