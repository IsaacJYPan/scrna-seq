import { describe, expect, it } from 'vitest';
import { savedResultLabel } from './AgentWorkflows';

describe('savedResultLabel', () => {
  it('does not repeat a date the name already carries', () => {
    const o = { name: 'Clusters · 2026-11-30', datasetName: 'pbmc.h5', createdAt: '2026-11-30T10:00:00Z' };
    expect(savedResultLabel(o, [o])).toBe('Clusters · 2026-11-30 · pbmc.h5');
  });

  it('does not repeat the resolution or date of a saved version', () => {
    const o = { name: '16 samples · clusters (resolution 0.8) · Saved 2026-12-01 22:05Z', resolution: 0.8, createdAt: '2026-12-01T22:05:00Z' };
    expect(savedResultLabel(o, [o])).toBe(o.name);
  });

  it('adds the time only when two results would read the same', () => {
    const a = { name: 'Clusters · 2026-11-30', createdAt: '2026-11-30T10:00:00Z' };
    const b = { name: 'Clusters · 2026-11-30', createdAt: '2026-11-30T15:00:00Z' };
    expect(savedResultLabel(a, [a, b])).not.toBe(savedResultLabel(b, [a, b]));
  });

  it('adds the date to a name without one', () => {
    const o = { name: 'Clusters', createdAt: '2026-11-30T10:00:00Z' };
    expect(savedResultLabel(o, [o])).toMatch(/^Clusters · /);
  });
});
