import { describe, expect, it } from 'vitest';
import { enrichmentRunProgress } from './enrichmentRunProgress';

const now = Date.parse('2026-12-06T12:05:30Z');

describe('enrichmentRunProgress', () => {
  it('returns nothing for finished or missing runs', () => {
    expect(enrichmentRunProgress(null, now)).toBeNull();
    for (const status of ['completed', 'failed', 'canceled']) {
      expect(enrichmentRunProgress({ status }, now)).toBeNull();
    }
  });

  it('reports time since the run started', () => {
    const progress = enrichmentRunProgress({ status: 'running', createdAt: '2026-12-06T12:00:00Z', startedAt: '2026-12-06T12:03:00Z' }, now);
    expect(progress.stage).toBe('Running');
    expect(progress.elapsed).toBe('Running for 2m 30s');
  });

  it('reports queue time for a queued run', () => {
    const progress = enrichmentRunProgress({ status: 'queued', createdAt: '2026-12-06T12:05:00Z' }, now);
    expect(progress.stage).toBe('Waiting to start');
    expect(progress.elapsed).toBe('Waiting for 30s');
  });

  it('reads the server time format as UTC', () => {
    // The server writes "YYYY-MM-DD HH:MM:SS" in UTC with no zone marker.
    const progress = enrichmentRunProgress({ status: 'running', startedAt: '2026-12-06 12:04:55' }, now);
    expect(progress.elapsed).toBe('Running for 35s');
  });

  it('omits the time when no timestamp is known', () => {
    expect(enrichmentRunProgress({ status: 'running' }, now).elapsed).toBeNull();
  });
});
