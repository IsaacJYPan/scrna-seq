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

  it('stays quiet for modest loss or missing counts', () => {
    expect(qcLossWarning({ preFilterCells: 1000, postFilterCells: 800 })).toBeNull();
    expect(qcLossWarning({ postFilterCells: 800 })).toBeNull();
    expect(qcLossWarning(null)).toBeNull();
    expect(qcLossWarning({ preFilterCells: 0, postFilterCells: 0 })).toBeNull();
  });
});
