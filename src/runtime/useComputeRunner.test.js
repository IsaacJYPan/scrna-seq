import { describe, expect, it } from 'vitest';
import { summarizeRunners } from './useComputeRunner';

describe('summarizeRunners', () => {
  it('keeps the server label in server mode', () => {
    expect(summarizeRunners({ computeMode: 'server', runners: [{ id: 'r', isDefault: true }] })).toEqual({ mode: 'server', runner: null });
  });
  it('reports the default runner and whether it is online', () => {
    expect(summarizeRunners({ computeMode: 'runner', runners: [
      { id: 'a', name: 'Old', online: true, isDefault: false },
      { id: 'b', name: 'Laptop', online: false, isDefault: true },
    ] })).toEqual({ mode: 'runner', runner: { id: 'b', name: 'Laptop', online: false } });
  });
  it('reports no runner when none is connected', () => {
    expect(summarizeRunners({ computeMode: 'runner', runners: [] })).toEqual({ mode: 'runner', runner: null });
    expect(summarizeRunners(null)).toBeNull();
  });
});
