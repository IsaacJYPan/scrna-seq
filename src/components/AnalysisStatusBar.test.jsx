import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import AnalysisStatusBar, { liveDisplayName } from './AnalysisStatusBar';

const base = {
  datasetInfo: { id: 'analysis_1', name: 'PBMC', liveState: 'attached' },
  unsavedLiveChanges: false, checkpointSaveState: { phase: 'idle', message: '' },
  checkpointSaveBusy: false,
};

describe('Analysis status', () => {
  it('reports automatic saving instead of asking for a Save click', () => {
    const view = render(<AnalysisStatusBar {...base} />);
    expect(screen.getByRole('status')).toHaveTextContent('All changes saved');
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    view.rerender(<AnalysisStatusBar {...base} unsavedLiveChanges />);
    expect(screen.getByRole('status')).toHaveTextContent('Changes will save in a moment');
    view.rerender(<AnalysisStatusBar {...base} unsavedLiveChanges checkpointSaveBusy checkpointSaveState={{ phase: 'saving', message: '' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Saving…');
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
  });

  it('offers a retry only after a save failed, and the history from the details', () => {
    const onSave = vi.fn(), onOpenHistory = vi.fn();
    render(<AnalysisStatusBar {...base} unsavedLiveChanges onSave={onSave} onOpenHistory={onOpenHistory}
      checkpointSaveState={{ phase: 'error', message: 'The current analysis could not be saved.' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Changes not saved');
    fireEvent.click(screen.getByRole('button', { name: 'Try saving again' }));
    expect(onSave).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('Status details'));
    expect(screen.getByText('The current analysis could not be saved.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View history' }));
    expect(onOpenHistory).toHaveBeenCalledOnce();
  });

  it('offers opening a durable saved version without suggesting it is live or editable', () => {
    const onOpenHistory = vi.fn();
    render(<AnalysisStatusBar {...base} datasetInfo={{ ...base.datasetInfo, liveState: 'saved' }} onOpenHistory={onOpenHistory} />);
    expect(screen.getByRole('status')).toHaveTextContent('Viewing a saved version');
    expect(screen.queryByRole('button', { name: 'Save current analysis' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open dataset from Runs & Results' }));
    expect(onOpenHistory).toHaveBeenCalledOnce();
  });

  it('describes uploaded files as not analyzed yet rather than a saved version', () => {
    render(<AnalysisStatusBar {...base} datasetInfo={{ ...base.datasetInfo, objectType: 'matrix', liveState: 'unknown' }} onOpenHistory={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Uploaded files, not analyzed yet');
    expect(screen.queryByRole('button', { name: 'Open dataset from Runs & Results' })).not.toBeInTheDocument();
  });

  it('recovers an already saved version when opening failed, without encouraging duplicate saves', () => {
    const onSave = vi.fn(), onOpenHistory = vi.fn();
    render(<AnalysisStatusBar {...base} unsavedLiveChanges onSave={onSave} onOpenHistory={onOpenHistory}
      checkpointSaveState={{ phase: 'error', durableSaved: true, message: 'Saved successfully, but opening failed.' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Saved; opening failed');
    expect(screen.queryByRole('button', { name: 'Save current analysis' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open dataset from Runs & Results' }));
    expect(onOpenHistory).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });
  it('says a dataset whose first load never finished has no data, without offering Open', () => {
    render(<AnalysisStatusBar {...base} datasetInfo={{ id: 'ao_1', name: 'PBMC', liveState: 'detached', hasSavedVersion: false }} />);
    expect(screen.getByRole('status')).toHaveTextContent('No data yet');
    expect(screen.queryByRole('button', { name: /open dataset/i })).not.toBeInTheDocument();
  });
});

describe('live analysis name', () => {
  it('names the stage the live analysis reached until the save renames the version', () => {
    expect(liveDisplayName('4 samples · QC preview', { unsaved: true, step: 'qc' })).toBe('4 samples · QC filtered (saving)');
    expect(liveDisplayName('4 samples · normalized', { unsaved: true, step: 'pca' })).toBe('4 samples · PCA (saving)');
    expect(liveDisplayName('4 samples · normalized', { unsaved: false, step: 'pca' })).toBe('4 samples · normalized');
    expect(liveDisplayName('My analysis', { unsaved: true, step: 'pca' })).toBe('My analysis');
  });
});

it('opens branches from a saved version and hides the shortcut during edits', () => {
  const onOpenBranches = vi.fn();
  const view = render(<AnalysisStatusBar {...base} onOpenBranches={onOpenBranches} />);
  fireEvent.click(screen.getByRole('button', { name: 'Branches' }));
  expect(onOpenBranches).toHaveBeenCalledOnce();
  view.rerender(<AnalysisStatusBar {...base} onOpenBranches={onOpenBranches} unsavedLiveChanges />);
  expect(screen.queryByRole('button', { name: 'Branches' })).toBeNull();
});
