import { describe, expect, it } from 'vitest';
import { categoryGridSize } from './usePlotGeometry';

const labels = (n, prefix = 'G') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe('categoryGridSize', () => {
  it('keeps a small grid small with square cells', () => {
    const size = categoryGridSize({ rows: labels(2), columns: labels(3), available: 1000 });
    expect(size.cell).toBe(44);
    expect(size.width - size.margin.l - size.margin.r).toBe(3 * 44);
    expect(size.height - size.margin.t - size.margin.b).toBe(2 * 44);
    expect(size.width).toBeLessThan(400);
  });

  it('shrinks cells to fit a larger grid into the space', () => {
    const size = categoryGridSize({ rows: labels(12), columns: labels(12), available: 600 });
    expect(size.cell).toBeLessThan(44);
    expect(size.width).toBeLessThanOrEqual(600);
  });

  it('scrolls rather than squeezing cells below the minimum', () => {
    const size = categoryGridSize({ rows: labels(5), columns: labels(80), available: 600 });
    expect(size.cell).toBe(18);
    expect(size.width).toBeGreaterThan(600);
  });

  it('turns long column labels', () => {
    expect(categoryGridSize({ rows: labels(2), columns: ['a much longer cell type name', 'another long one'] }).tickangle).toBe(-45);
    expect(categoryGridSize({ rows: labels(2), columns: ['0', '1'] }).tickangle).toBe(0);
  });
});
