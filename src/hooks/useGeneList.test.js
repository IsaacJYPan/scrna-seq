import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useGeneList } from './useGeneList';

it('shares pending and completed requests and invalidates on revision changes', async () => {
  const callApi = vi.fn().mockResolvedValueOnce({ genes: ['CD3E'] }).mockResolvedValue({ genes: ['LYZ'] });
  const props = { callApi, datasetInfo: { id: 'one' }, sessionReady: true, currentProvId: 'initial' };
  const first = renderHook(useGeneList, { initialProps: props });
  const second = renderHook(useGeneList, { initialProps: props });
  first.unmount();
  await waitFor(() => expect(second.result.current).toEqual(['CD3E']));
  const third = renderHook(useGeneList, { initialProps: props });
  await waitFor(() => expect(third.result.current).toEqual(['CD3E']));
  expect(callApi).toHaveBeenCalledTimes(1);
  third.rerender({ ...props, currentProvId: 'updated' });
  await waitFor(() => expect(third.result.current).toEqual(['LYZ']));
  expect(callApi).toHaveBeenCalledTimes(2);
});
