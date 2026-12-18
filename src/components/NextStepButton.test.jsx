import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import NextStepButton from './NextStepButton';

describe('NextStepButton', () => {
  it('appears only after the step ran and opens the next step', () => {
    const setActiveTab = vi.fn();
    const { rerender } = render(<NextStepButton step="qc" done={false} setActiveTab={setActiveTab} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<NextStepButton step="qc" done setActiveTab={setActiveTab} />);
    fireEvent.click(screen.getByRole('button', { name: /Next: Normalize/ }));
    expect(setActiveTab).toHaveBeenCalledWith('normalize');
    rerender(<NextStepButton step="umap" done setActiveTab={setActiveTab} />);
    fireEvent.click(screen.getByRole('button', { name: /Next: Marker genes/ }));
    expect(setActiveTab).toHaveBeenLastCalledWith('deg');
  });
});
