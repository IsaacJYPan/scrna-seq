import { describe, it, expect, vi } from 'vitest';
const { prepareLocalR } = require('./localSetup.cjs');
const { downloadUrl } = require('./rSetup.cjs');

function fixture(check, choice = 0) {
  return {
    ask: vi.fn(async () => choice), openDownload: vi.fn(), progress: vi.fn(),
    tools: {
      MIN_R_VERSION: '4.3.0', downloadUrl: () => downloadUrl('darwin'),
      findRscript: () => check ? '/path with spaces/Rscript' : null,
      checkR: vi.fn(async () => check),
      installMissing: vi.fn(async () => ({ stillMissing: [] })),
    },
  };
}

describe('desktop local analysis setup', () => {
  it('opens the correct CRAN page and waits for the user to retry', async () => {
    expect(downloadUrl('win32')).toBe('https://cloud.r-project.org/bin/windows/base/');
    for (const check of [null, { tooOld: true, version: '4.2' }]) {
      const options = fixture(check);
      expect(await prepareLocalR(options)).toBe(false);
      expect(options.openDownload).toHaveBeenCalledWith('https://cloud.r-project.org/bin/macosx/');
      expect(options.tools.installMissing).not.toHaveBeenCalled();
    }
  });
  it('continues without a prompt when all requirements are met', async () => {
    const options = fixture({ missing: [], extraMissing: ['CellChat'] });
    expect(await prepareLocalR(options)).toBe(true);
    expect(options.ask).not.toHaveBeenCalled();
  });
  it('installs only required packages after confirmation', async () => {
    const options = fixture({ missing: ['Seurat'], extraMissing: ['CellChat'] });
    expect(await prepareLocalR(options)).toBe(true);
    expect(options.ask).toHaveBeenCalledBefore(options.tools.installMissing);
    expect(options.tools.installMissing).toHaveBeenCalledWith('/path with spaces/Rscript', ['Seurat'], { onProgress: options.progress });
  });
  it.each([1, 2])('supports skipping or canceling without installing (choice %i)', async choice => {
    const options = fixture({ missing: ['Seurat'] }, choice);
    expect(await prepareLocalR(options)).toBe(choice === 1);
    expect(options.tools.installMissing).not.toHaveBeenCalled();
  });
  it('identifies failed packages for a retry', async () => {
    const options = fixture({ missing: ['Seurat'] });
    options.tools.installMissing.mockResolvedValue({ stillMissing: ['Seurat'] });
    await expect(prepareLocalR(options)).rejects.toThrow(/Seurat.*retry/);
  });
});
