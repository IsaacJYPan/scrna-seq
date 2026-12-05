import { describe, expect, it } from 'vitest';
import { conditionModelFormula } from './conditionModel';
import { validateReplicates } from './experimentalDesign';
import { conditionDesignBody } from './rWorkerBridge';

const sample = (id, conditionId, batch) => ({ id, condition_id: conditionId, donor_code: null, batch });
const contrast = { numeratorConditionId: 'stim', denominatorConditionId: 'ctrl', unitOfReplication: 'sample', covariates: ['batch'] };

describe('batch-adjusted comparisons', () => {
  it('writes the model formula from its terms', () => {
    expect(conditionModelFormula({})).toBe('~ condition');
    expect(conditionModelFormula({ covariates: ['batch'] })).toBe('~ batch + condition');
    expect(conditionModelFormula({ paired: true, covariates: ['batch'] })).toBe('~ donor + batch + condition');
  });

  it('accepts batches that each hold both conditions', () => {
    const rows = [sample('a', 'ctrl', 'B1'), sample('b', 'ctrl', 'B2'), sample('c', 'stim', 'B1'), sample('d', 'stim', 'B2')];
    expect(validateReplicates(rows, contrast).issues).toEqual([]);
  });

  it('refuses a batch that cannot be told apart from condition', () => {
    const rows = [sample('a', 'ctrl', 'B1'), sample('b', 'ctrl', 'B1'), sample('c', 'stim', 'B2'), sample('d', 'stim', 'B2')];
    expect(validateReplicates(rows, contrast).issues).toContain('Each batch holds only one condition, so batch and condition cannot be told apart.');
    const missing = [sample('a', 'ctrl', 'B1'), sample('b', 'ctrl', ''), sample('c', 'stim', 'B1'), sample('d', 'stim', 'B2')];
    expect(validateReplicates(missing, contrast).issues).toContain('Every sample needs a batch to adjust for batch.');
  });

  it('sends the batch to R only when the model uses it', () => {
    const samples = ['C1', 'C2', 'T1', 'T2'].map((name, index) => ({
      sampleId: name, condition: index < 2 ? 'denominator' : 'numerator', donorCode: null, unitId: name,
      cellMetadataColumn: 'orig.ident', cellMetadataValue: name, batch: index % 2 ? 'B2' : 'B1',
    }));
    const base = { unitOfReplication: 'sample', paired: false, cellTypeColumn: 'seurat_clusters' };
    const plain = conditionDesignBody({ contrast: { ...base, covariates: [] }, samples });
    expect(plain.model_formula).toBe('~ condition');
    expect(plain.samples[0]).not.toHaveProperty('batch');
    const batched = conditionDesignBody({ contrast: { ...base, covariates: ['batch'] }, samples });
    expect(batched.model_formula).toBe('~ batch + condition');
    expect(batched.samples.map(row => row.batch)).toEqual(['B1', 'B2', 'B1', 'B2']);
    expect(() => conditionDesignBody({ contrast: { ...base, covariates: ['percent.mt'] }, samples })).toThrow();
  });
});

describe('overall tests across several conditions', () => {
  const overall = {
    numeratorConditionId: 'low', denominatorConditionId: 'ctrl', unitOfReplication: 'sample',
    testKind: 'overall', conditionIds: ['ctrl', 'low', 'high'],
  };
  const rows = ['ctrl', 'low', 'high'].flatMap((id) => [sample(`${id}1`, id), sample(`${id}2`, id)]);

  it('needs two units in every condition, not only two of them', () => {
    expect(validateReplicates(rows, overall).issues).toEqual([]);
    const short = rows.filter((row) => row.id !== 'high2');
    expect(validateReplicates(short, overall).issues[0]).toMatch(/needs at least two (samples|donors)/);
  });

  it('sends real levels and marks the test, leaving a pairwise body unchanged', () => {
    const samples = rows.map((row, index) => ({
      sampleId: row.id, condition: ['reference', 'reference', 'level_1', 'level_1', 'level_2', 'level_2'][index],
      unitId: row.id, cellMetadataColumn: 'orig.ident', cellMetadataValue: row.id,
    }));
    const body = conditionDesignBody({ contrast: { ...overall, cellTypeColumn: 'seurat_clusters' }, samples });
    expect(body.test).toBe('overall');
    expect(body.model_formula).toBe('~ condition');
    const pairwise = conditionDesignBody({
      contrast: { unitOfReplication: 'sample', cellTypeColumn: 'seurat_clusters' },
      samples: samples.slice(0, 4).map((item, index) => ({ ...item, condition: index < 2 ? 'denominator' : 'numerator' })),
    });
    expect(Object.keys(pairwise)).not.toContain('test');
    // Levels from one kind of test are refused in the other.
    expect(() => conditionDesignBody({ contrast: { unitOfReplication: 'sample' }, samples })).toThrow();
  });
});
