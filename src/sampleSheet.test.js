import { describe, it, expect } from 'vitest';
import { parseSampleSheet, applySampleSheet, sampleSheetTemplate } from './sampleSheet';

const datasets = [
  { id: 'd1', originalFilename: 'kang_ctrl_donor101.h5' },
  { id: 'd2', originalFilename: 'kang_stim_donor101.h5' },
  { id: 'd3', originalFilename: 'kang_ctrl_donor107.h5' },
];
const rows = datasets.map(dataset => ({
  datasetId: dataset.id, sampleName: dataset.originalFilename.replace('.h5', ''), conditionName: '', donorCode: '', batch: '',
}));

describe('pasted sample sheet', () => {
  it('reads tab or comma separated lines and skips a header', () => {
    expect(parseSampleSheet('file\tcondition\tdonor\nkang_ctrl_donor101.h5\tcontrol\t101\n\n')).toEqual([
      { line: 'kang_ctrl_donor101.h5\tcontrol\t101', name: 'kang_ctrl_donor101.h5', conditionName: 'control', donorCode: '101', batch: '' },
    ]);
    expect(parseSampleSheet('"a.h5", treated , d1, b2')[0]).toMatchObject({ name: 'a.h5', conditionName: 'treated', donorCode: 'd1', batch: 'b2' });
  });

  it('fills matching files by file or sample name and reports what it could not use', () => {
    const result = applySampleSheet([
      'kang_ctrl_donor101.h5,control,101',
      'KANG_STIM_DONOR101,IFN-beta,101,run2',
      'kang_ctrl_donor999.h5,control,999',
      'kang_ctrl_donor107.h5,,107',
    ].join('\n'), rows, datasets);
    expect(result.filled).toBe(2);
    expect(result.rows[0]).toMatchObject({ conditionName: 'control', donorCode: '101', batch: '' });
    expect(result.rows[1]).toMatchObject({ conditionName: 'IFN-beta', donorCode: '101', batch: 'run2' });
    expect(result.rows[2].conditionName).toBe('');
    expect(result.unmatched).toEqual(['kang_ctrl_donor999.h5']);
    expect(result.missingCondition).toEqual(['kang_ctrl_donor107.h5']);
    expect(result.notCovered).toEqual(['kang_ctrl_donor107']);
  });

  it('writes a template that round-trips', () => {
    const filled = rows.map((row, index) => ({ ...row, conditionName: index ? 'IFN-beta' : 'control', donorCode: '101' }));
    const template = sampleSheetTemplate(filled, datasets);
    expect(template.split('\n')[0]).toBe('file\tcondition\tdonor\tbatch');
    expect(applySampleSheet(template, rows, datasets).rows).toEqual(filled);
  });
});

describe('multi-condition run parameters', () => {
  it('sends sample integration only for a full multi-sample LogNormalize run', async () => {
    const { runParams } = await import('./components/SeuratPipelinePanel');
    const params = { normalizationMethod: 'LogNormalize', integrationMethod: 'rpca', clusterResolution: 0.8 };
    expect(runParams(params, { multiSample: true }).integrationMethod).toBe('rpca');
    expect(runParams(params, { multiSample: false }).integrationMethod).toBeUndefined();
    expect(runParams(params, { multiSample: true, preview: true })).toMatchObject({ stopAfter: 'qc', applyQcFilter: false });
    expect(runParams(params, { multiSample: true, preview: true }).integrationMethod).toBeUndefined();
    expect(runParams({ ...params, normalizationMethod: 'SCTransform' }, { multiSample: true }).integrationMethod).toBeUndefined();
    expect(runParams({ ...params, integrationMethod: 'none' }, { multiSample: true }).integrationMethod).toBeUndefined();
    expect(runParams({ ...params, binSizeUm: 8 }, { spatial: true }).binSizeUm).toBe(8);
    expect(runParams({ ...params, binSizeUm: 8 }, {}).binSizeUm).toBeUndefined();
    expect(runParams({ ...params, binSizeUm: null }, { spatial: true })).not.toHaveProperty('binSizeUm');
    const sections = runParams({ ...params, integrationMethod: 'harmony', integrationBatch: 'donor' }, { multiSample: true, spatial: true });
    expect(sections.integrationMethod).toBe('harmony');
    expect(sections).not.toHaveProperty('integrationBatch');
    expect(runParams(params, { multiSample: true, spatial: true })).not.toHaveProperty('integrationMethod');
  });
});
