import { describe, it, expect } from 'vitest';
import { qcLossWarning } from './seuratPipelinePanelModel';

describe('QC loss warning', () => {
  it('warns when quality control removed most cells', () => {
    const text = qcLossWarning({ preFilterCells: 17166, postFilterCells: 5166 });
    expect(text).toMatch(/removed 70% of cells \(kept 5,166 of 17,166\)/);
    expect(text).toMatch(/Preview QC first/);
  });

  it('says spots for spatial data', () => {
    expect(qcLossWarning({ preFilterCells: 100, postFilterCells: 10 }, true)).toMatch(/90% of spots/);
  });

  it('does not say 100% while some cells remain', () => {
    expect(qcLossWarning({ preFilterCells: 2700, postFilterCells: 3 })).toMatch(/removed over 99% of cells \(kept 3 of 2,700\)/);
    expect(qcLossWarning({ preFilterCells: 2700, postFilterCells: 0 })).toMatch(/removed 100% of cells/);
  });

  it('stays quiet for modest loss or missing counts', () => {
    expect(qcLossWarning({ preFilterCells: 1000, postFilterCells: 800 })).toBeNull();
    expect(qcLossWarning({ postFilterCells: 800 })).toBeNull();
    expect(qcLossWarning(null)).toBeNull();
    expect(qcLossWarning({ preFilterCells: 0, postFilterCells: 0 })).toBeNull();
  });
});
