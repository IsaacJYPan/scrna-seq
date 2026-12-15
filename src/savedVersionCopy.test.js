import { describe, it, expect, vi } from 'vitest';
import { copySavedVersionToComputer, copySavedVersionToServer } from './savedVersionCopy';

describe('copySavedVersionToServer', () => {
  it('waits until the server holds the saved version', async () => {
    const api = {
      copyAnalysisObjectToServer: vi.fn().mockResolvedValue({ location: 'computer', transfer: { state: 'copying' } }),
      getAnalysisObjectPlacement: vi.fn()
        .mockResolvedValueOnce({ location: 'computer', transfer: { state: 'copying' } })
        .mockResolvedValueOnce({ location: 'server', transfer: { state: 'done' } }),
    };
    await expect(copySavedVersionToServer(api, 'p1', 'ao_1', { intervalMs: 1 })).resolves.toMatchObject({ location: 'server' });
    expect(api.copyAnalysisObjectToServer).toHaveBeenCalledWith('p1', 'ao_1');
    expect(api.getAnalysisObjectPlacement).toHaveBeenCalledTimes(2);
  });

  it('reports why a copy failed', async () => {
    const api = {
      copyAnalysisObjectToServer: vi.fn().mockResolvedValue({ location: 'computer', transfer: { state: 'copying' } }),
      getAnalysisObjectPlacement: vi.fn().mockResolvedValue({ location: 'computer', transfer: { state: 'failed', error: 'The copy did not finish.' } }),
    };
    await expect(copySavedVersionToServer(api, 'p1', 'ao_1', { intervalMs: 1 })).rejects.toThrow('The copy did not finish.');
  });

  it('passes on a refusal from the server', async () => {
    const api = {
      copyAnalysisObjectToServer: vi.fn().mockRejectedValue(Object.assign(new Error('"laptop" is offline.'), { code: 'RUNNER_OFFLINE' })),
      getAnalysisObjectPlacement: vi.fn(),
    };
    await expect(copySavedVersionToServer(api, 'p1', 'ao_1')).rejects.toMatchObject({ code: 'RUNNER_OFFLINE' });
    expect(api.getAnalysisObjectPlacement).not.toHaveBeenCalled();
  });
});

describe('copySavedVersionToComputer', () => {
  it('waits until the default computer holds the saved version', async () => {
    const copying = { location: 'computer', computerTransfer: { state: 'copying' } };
    const api = {
      copyAnalysisObjectToComputer: vi.fn().mockResolvedValue(copying),
      getAnalysisObjectPlacement: vi.fn()
        .mockResolvedValueOnce(copying)
        .mockResolvedValueOnce({ location: 'computer', copies: [{ name: 'desktop' }], computerTransfer: { state: 'done' } }),
    };
    await expect(copySavedVersionToComputer(api, 'p1', 'ao_1', { intervalMs: 1 })).resolves.toMatchObject({ copies: [{ name: 'desktop' }] });
    expect(api.getAnalysisObjectPlacement).toHaveBeenCalledTimes(2);
  });

  it('says why a copy failed', async () => {
    const api = {
      copyAnalysisObjectToComputer: vi.fn().mockResolvedValue({ location: 'computer', computerTransfer: { state: 'copying' } }),
      getAnalysisObjectPlacement: vi.fn().mockResolvedValue({ location: 'computer', computerTransfer: { state: 'failed', error: 'Check that both computers are running.' } }),
    };
    await expect(copySavedVersionToComputer(api, 'p1', 'ao_1', { intervalMs: 1 })).rejects.toThrow('both computers');
  });
});
