import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTabParams, carryTabParams } from './useTabParams';

describe('useTabParams', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps its field updater stable while state changes', () => {
    const { result, rerender } = renderHook(
      ({ objectId }) => useTabParams('qc', 'owner@example.com', objectId, { threshold: 1 }),
      { initialProps: { objectId: 'ao_one' } }
    );
    const initialUpdater = result.current[1];

    act(() => initialUpdater('threshold', 2));
    expect(result.current[0].threshold).toBe(2);

    rerender({ objectId: 'ao_one' });
    expect(result.current[1]).toBe(initialUpdater);
  });

  it('shows a change made on one page to other mounted pages reading the same settings', () => {
    const pca = renderHook(() => useTabParams('pca', 'owner@example.com', 'ao_one', { dims: '' }));
    const cluster = renderHook(() => useTabParams('pca', 'owner@example.com', 'ao_one', { dims: '' }));
    act(() => pca.result.current[1]('dims', 12));
    expect(cluster.result.current[0].dims).toBe(12);
  });

  it('settles when pages reading the same settings list different defaults', () => {
    const errors = [];
    const original = console.error;
    console.error = (...args) => { errors.push(args.join(' ')); };
    try {
      const pca = renderHook(() => useTabParams('pca', 'owner@example.com', 'ao_one', { npcs: 50, dims: '' }));
      const integration = renderHook(() => useTabParams('pca', 'owner@example.com', 'ao_one', { dims: '' }));
      act(() => pca.result.current[1]('dims', 12));
      expect(integration.result.current[0].dims).toBe(12);
      expect(pca.result.current[0]).toEqual({ npcs: 50, dims: 12 });
      expect(JSON.parse(localStorage.getItem('cairn_params_pca_owner_example_com_ao_one')))
        .toEqual({ npcs: 50, dims: 12 });
    } finally {
      console.error = original;
    }
    expect(errors.filter((line) => line.includes('Maximum update depth'))).toEqual([]);
  });

  it('reloads persisted values when the analysis scope changes', async () => {
    localStorage.setItem(
      'cairn_params_qc_owner_example_com_ao_two',
      JSON.stringify({ threshold: 7 })
    );
    const { result, rerender } = renderHook(
      ({ objectId }) => useTabParams('qc', 'owner@example.com', objectId, { threshold: 1 }),
      { initialProps: { objectId: 'ao_one' } }
    );

    rerender({ objectId: 'ao_two' });
    await waitFor(() => expect(result.current[0].threshold).toBe(7));
  });
});

describe('carryTabParams', () => {
  it('copies every step setting to the saved version without overwriting its own', () => {
    localStorage.clear();
    localStorage.setItem('cairn_params_deg_a_b_c_ao_1', JSON.stringify({ minPct: 0.25 }));
    localStorage.setItem('cairn_params_cluster_a_b_c_ao_1', JSON.stringify({ resolution: 0.5 }));
    localStorage.setItem('cairn_params_cluster_a_b_c_ao_2', JSON.stringify({ resolution: 1.2 }));
    localStorage.setItem('cairn_params_cluster_other_ao_1', JSON.stringify({ resolution: 9 }));
    expect(carryTabParams('a.b@c', 'ao_1', 'ao_2')).toBe(1);
    expect(JSON.parse(localStorage.getItem('cairn_params_deg_a_b_c_ao_2'))).toEqual({ minPct: 0.25 });
    expect(JSON.parse(localStorage.getItem('cairn_params_cluster_a_b_c_ao_2'))).toEqual({ resolution: 1.2 });
    expect(carryTabParams('a.b@c', 'ao_1', 'ao_1')).toBe(0);
  });
});
