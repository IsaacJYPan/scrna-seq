import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LiveUnavailable from './LiveUnavailable';
import { FigureProjectProvider } from '../figures/FigureProjectContext';

it('says the saved version is not open, not that a step is missing, and links to Runs & Results', () => {
  const onOpenTab = vi.fn();
  render(<LiveUnavailable onOpenTab={onOpenTab} />);
  expect(screen.getByRole('heading', { name: 'Saved version not open' })).toBeInTheDocument();
  expect(screen.queryByText(/Run PCA first/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open Runs & Results' }));
  expect(onOpenTab).toHaveBeenCalledWith('history');
});

it('shows progress while the saved version is being reopened', () => {
  render(<LiveUnavailable reopening onOpenTab={vi.fn()} />);
  expect(screen.getByRole('heading', { name: 'Reopening your saved version' })).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('points uploaded files that were never analyzed to Pipelines', () => {
  const onOpenTab = vi.fn();
  render(<LiveUnavailable uploadedOnly onOpenTab={onOpenTab} />);
  expect(screen.getByRole('heading', { name: 'Not analyzed yet' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open Pipelines' }));
  expect(onOpenTab).toHaveBeenCalledWith('pipeline-manager');
});

it('tells an Analyst to branch from a version another member saved', () => {
  render(<FigureProjectProvider value={{ role: 'analyst', canWrite: true, ownedByOther: true }}><LiveUnavailable onOpenTab={vi.fn()} /></FigureProjectProvider>);
  expect(screen.getByRole('heading', { name: 'Saved by another member' })).toBeInTheDocument();
  expect(screen.getByText(/create your own branch from it in Runs & Results/)).toBeInTheDocument();
});

it('tells a Viewer what the role can see instead of asking to open the version', () => {
  const onOpenTab = vi.fn();
  render(<FigureProjectProvider value={{ role: 'viewer', canWrite: false }}><LiveUnavailable onOpenTab={onOpenTab} /></FigureProjectProvider>);
  expect(screen.getByRole('heading', { name: 'Viewers see saved results' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open Analyses' }));
  expect(onOpenTab).toHaveBeenCalledWith('analyses');
});
