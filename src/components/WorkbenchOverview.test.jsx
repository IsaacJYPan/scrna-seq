import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import WorkbenchOverview from './WorkbenchOverview';

const project = { id: 'proj_1', role: 'owner' };
const empty = { id: 'ao_1', source: 'pbmc3k_demo', liveState: 'detached', hasSavedVersion: false };

describe('Workbench next step', () => {
  it('sends uploaded files that no pipeline has run on to Pipelines', () => {
    const setActiveTab = vi.fn();
    const raw = { id: 'ao_raw', objectType: 'matrix', liveState: 'detached', hasSavedVersion: false };
    render(<WorkbenchOverview activeProject={project} selectedObject={raw} activeProjectObjects={[raw]}
      setActiveTab={setActiveTab} setShowLoadModal={vi.fn()} />);
    expect(screen.queryByText(/did not finish/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Pipelines' }));
    expect(setActiveTab).toHaveBeenCalledWith('pipeline-manager');
  });
  it('says a run on uploaded files is already waiting instead of asking for one', async () => {
    window.electronAPI = { listProjectJobs: vi.fn(async () => [{ id: 'job_1', status: 'queued', analysisObjectId: 'ao_raw' }]) };
    const setActiveTab = vi.fn();
    const raw = { id: 'ao_raw', objectType: 'matrix', liveState: 'detached', hasSavedVersion: false };
    render(<WorkbenchOverview activeProject={project} selectedObject={raw} activeProjectObjects={[raw]}
      setActiveTab={setActiveTab} setShowLoadModal={vi.fn()} />);
    expect(await screen.findByText(/waiting to start/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Runs & results' }));
    expect(setActiveTab).toHaveBeenCalledWith('history');
    delete window.electronAPI;
  });

  it('offers loading again for a dataset whose first load never finished', () => {
    const setShowLoadModal = vi.fn();
    render(<WorkbenchOverview activeProject={project} selectedObject={empty} activeProjectObjects={[empty]}
      setActiveTab={vi.fn()} setShowLoadModal={setShowLoadModal} />);
    expect(screen.getByText(/did not finish, so it has no data yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Runs & Results/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add dataset' }));
    expect(setShowLoadModal).toHaveBeenCalledWith(true);
  });

  it('offers reloading the PBMC demo only when a reload is possible', () => {
    const onReloadPbmcDemo = vi.fn();
    render(<WorkbenchOverview activeProject={project} selectedObject={empty} activeProjectObjects={[empty]}
      setActiveTab={vi.fn()} setShowLoadModal={vi.fn()} onReloadPbmcDemo={onReloadPbmcDemo} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reload PBMC demo' }));
    expect(onReloadPbmcDemo).toHaveBeenCalledOnce();
  });
});
