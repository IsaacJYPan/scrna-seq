import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import QueuedComputeNote from './QueuedComputeNote';

const offline = { where: 'runner', status: 'unavailable', runnerName: 'Lab laptop', serverCanRun: true };
const job = { id: 'job_1a', jobType: 'seurat.pipeline.v1', runnerId: 'runner_1' };

describe('QueuedComputeNote', () => {
  afterEach(() => { delete window.electronAPI; });

  it('moves a waiting run to the server and then says so', async () => {
    const runProjectJobOnServer = vi.fn().mockResolvedValue({ ...job, runnerId: null });
    window.electronAPI = { getComputeRuntimeStatus: vi.fn().mockResolvedValue(offline), runProjectJobOnServer };
    const onMoved = vi.fn();
    render(<QueuedComputeNote createdAt={new Date().toISOString()} job={job} projectId="proj_1" onMoved={onMoved} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run on the server instead' }));
    expect(await screen.findByText(/Moved to this server/)).toBeInTheDocument();
    expect(runProjectJobOnServer).toHaveBeenCalledWith('proj_1', 'job_1a');
    expect(onMoved).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Run on the server instead' })).toBeNull();
  });

  it('does not blame the offline computer for a run already on the server', async () => {
    window.electronAPI = { getComputeRuntimeStatus: vi.fn().mockResolvedValue(offline), runProjectJobOnServer: vi.fn() };
    const { container } = render(<QueuedComputeNote createdAt={new Date().toISOString()} job={{ ...job, runnerId: null }} projectId="proj_1" />);
    await vi.waitFor(() => expect(window.electronAPI.getComputeRuntimeStatus).toHaveBeenCalled());
    expect(container.textContent).not.toMatch(/Lab laptop/);
    expect(screen.queryByRole('button', { name: 'Run on the server instead' })).toBeNull();
  });
});
