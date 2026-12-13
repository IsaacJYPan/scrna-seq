import { afterEach, expect, it, vi } from 'vitest';
import { visibleInterval } from './visibleInterval';

const setHidden = (value) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
afterEach(() => { vi.useRealTimers(); setHidden(false); });

it('skips ticks while the page is hidden and catches up once when shown', () => {
  vi.useFakeTimers();
  const callback = vi.fn();
  const stop = visibleInterval(callback, 1000);
  vi.advanceTimersByTime(1000);
  expect(callback).toHaveBeenCalledTimes(1);
  setHidden(true);
  vi.advanceTimersByTime(5000);
  expect(callback).toHaveBeenCalledTimes(1);
  setHidden(false);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(callback).toHaveBeenCalledTimes(2);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(callback).toHaveBeenCalledTimes(2);
  stop();
  vi.advanceTimersByTime(5000);
  expect(callback).toHaveBeenCalledTimes(2);
});
