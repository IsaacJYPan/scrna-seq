import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HiddenDatasets from './HiddenDatasets';

afterEach(() => { delete window.electronAPI; });

describe('HiddenDatasets', () => {
  it('offers no link when nothing in the project is hidden', async () => {
    const listProjectAnalysisObjects = vi.fn(async () => [{ id: 'ao_1', displayName: 'PBMC' }]);
    window.electronAPI = { listProjectAnalysisObjects };
    const { container } = render(<HiddenDatasets projectId="proj_1" />);
    await waitFor(() => expect(listProjectAnalysisObjects).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('lists hidden datasets once one is hidden', async () => {
    window.electronAPI = {
      listProjectAnalysisObjects: vi.fn(async () => [{ id: 'ao_1', displayName: 'Old run', hiddenAt: '2026-12-01T00:00:00Z' }]),
    };
    render(<HiddenDatasets projectId="proj_1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show hidden datasets' }));
    expect(await screen.findByText('Old run')).toBeInTheDocument();
  });
});
