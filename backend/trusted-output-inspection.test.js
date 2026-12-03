import { describe, it, expect } from 'vitest';

const { trustedOutput, jsonTablePage, coverageWarnings } = require('./automation/inspection');
const { coverageFromMetrics, coverageFromMetadata, technicalValidation } = require('./resourceAdmission/coverage');

const overview = JSON.stringify([
  { cell_type: 'B', status: 'skipped', n_sig: null, _internal: 1 },
  { cell_type: 'T', status: 'tested', n_sig: 73 },
]);
const genes = JSON.stringify([
  { cluster: '9', gene: 'ISG15', logFC: 5.1, FDR: 0.01 },
  { cluster: '9', gene: 'IFIT3', logFC: 7.5122, FDR: 0.001 },
  { cluster: '3', gene: 'CD3E', logFC: 'NA', FDR: 0.5 },
]);

describe('approved method outputs for agents', () => {
  it('recognises readable tables and figures by their declared output type', () => {
    const row = (type, mime) => ({ artifact_type: 'trusted_method_output', mime_type: mime });
    expect(trustedOutput(row('x', 'application/json'), { outputType: 'table', port: 'top-genes' }))
      .toEqual({ port: 'top-genes', table: true, figure: false, metrics: false });
    expect(trustedOutput(row('x', 'image/png'), { outputType: 'figure', port: 'volcano' }).figure).toBe(true);
    expect(trustedOutput(row('x', 'application/octet-stream'), { outputType: 'rds', port: 'Bad Port' }))
      .toEqual({ port: null, table: false, figure: false, metrics: false });
    expect(trustedOutput({ artifact_type: 'table' }, { outputType: 'table' })).toBeNull();
  });

  it('pages a JSON table, hides internal columns and lists its groups', () => {
    const page = jsonTablePage(overview);
    expect(page.columns).toEqual(['cell_type', 'status', 'n_sig']);
    expect(page.rows).toEqual([['B', 'skipped', ''], ['T', 'tested', 73]]);
    expect(page).toMatchObject({ groupColumn: 'cell_type', groups: ['B', 'T'], totalRows: 2, hasMore: false });
  });

  it('filters by group and sorts numerically with missing values last', () => {
    expect(jsonTablePage(genes, { sort: 'logFC:desc' }).rows.map((r) => r[1])).toEqual(['IFIT3', 'ISG15', 'CD3E']);
    expect(jsonTablePage(genes, { sort: 'FDR:asc', group: '9' }).rows.map((r) => r[1])).toEqual(['IFIT3', 'ISG15']);
    expect(jsonTablePage(genes, { limit: 1, offset: 1 })).toMatchObject({ totalRows: 3, hasMore: true });
    expect(() => jsonTablePage(genes, { sort: 'nope' })).toThrow(/No column named nope/);
    expect(jsonTablePage(genes, { where: 'gene=ISG15,CD3E' }).rows.map((r) => r[1])).toEqual(['ISG15', 'CD3E']);
    expect(jsonTablePage(genes, { where: 'gene=ISG15', group: '3' }).rows).toEqual([]);
    expect(() => jsonTablePage(genes, { where: 'nope=1' })).toThrow(/No column named nope/);
    expect(() => jsonTablePage(genes, { where: 'gene' })).toThrow(/where is/);
    expect(() => jsonTablePage('{"a":[1]', {})).toThrow(/not valid JSON/);
    expect(() => jsonTablePage('[1,2]', {})).toThrow(/not a table/);
  });

  it('warns when most of a method\'s groups were skipped', () => {
    expect(coverageWarnings({ cell_types_tested: 1, cell_types_skipped: 15 })[0])
      .toMatch(/^Only 1 of 16 cell types were tested; 15 were skipped/);
    expect(coverageWarnings({ cell_types_tested: 10, cell_types_skipped: 2 })).toEqual([]);
    expect(coverageWarnings(null)).toEqual([]);
  });

  it('reads coverage from method summaries, recorded coverage and the built-in condition comparison', () => {
    expect(coverageFromMetrics({ n_pathways_tested: 40 })).toBeNull();
    expect(coverageFromMetrics({ cell_types_tested: 1, cell_types_skipped: 15 })).toMatchObject({ tested: 1, total: 16, low: true });
    expect(coverageFromMetadata({ coverage: { tested: 5, skipped: 5, unit: 'cell types' } })).toMatchObject({ low: true, text: '5 of 10 cell types tested' });
    expect(coverageFromMetadata({ summary: { testedCellTypeCount: 6, skippedCellTypes: ['B'] } })).toMatchObject({ total: 7, low: false });
    expect(coverageFromMetadata({ summary: { cells: 10 } })).toBeNull();
    expect(technicalValidation(coverageFromMetadata({ coverage: { tested: 0, skipped: 3 } }))).toBe('passed_with_warnings');
    expect(technicalValidation(null)).toBe('passed');
  });
});
