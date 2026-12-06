import { describe, it, expect } from 'vitest';

const { sanitizeConditionComparisonSummary } = require('./rBridge/summaries');

describe('condition comparison skip details', () => {
  it('keeps why each group was skipped and the samples short of cells', () => {
    const summary = sanitizeConditionComparisonSummary({
      summary: {
        skipped_cell_types: ['0', '1'],
        min_cells_per_unit: 20,
        skipped_details: [
          { cell_type: '0', reason: 'few_cells', short_units: [{ unit: 'GSM1', condition: 'numerator', cells: 4 }, { unit: 'GSM2', condition: 'denominator', cells: 0 }] },
          { cell_type: '1', reason: 'confounded', short_units: [] },
          { cell_type: '2', reason: 'made_up', short_units: [] },
          { cell_type: '3', reason: 'few_cells', short_units: [{ unit: 'GSM3', cells: 'lots' }] },
        ],
      },
    });
    expect(summary.minCellsPerUnit).toBe(20);
    expect(summary.skippedDetails).toEqual([
      { cellType: '0', reason: 'few_cells', shortUnits: [{ unit: 'GSM1', condition: 'numerator', cells: 4 }, { unit: 'GSM2', condition: 'denominator', cells: 0 }] },
      { cellType: '1', reason: 'confounded', shortUnits: [] },
      { cellType: '3', reason: 'few_cells', shortUnits: [] },
    ]);
  });

  it('is empty for an older result without details', () => {
    const summary = sanitizeConditionComparisonSummary({ summary: { skipped_cell_types: ['0'] } });
    expect(summary.skippedDetails).toEqual([]);
    expect(summary.minCellsPerUnit).toBeNull();
  });
});
