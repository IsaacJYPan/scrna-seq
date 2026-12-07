import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import LoadModal from './LoadModal';

afterEach(() => { delete window.electronAPI; });

function renderModal(health) {
  window.electronAPI = { apiRequest: vi.fn(async () => health) };
  render(<LoadModal onClose={vi.fn()} onLoaded={vi.fn()} loadingId={null} setLoadingId={vi.fn()} activeProjectId="proj_1" legacyLocalImportsEnabled />);
}

it('marks H5AD unavailable when the server lacks SeuratDisk', async () => {
  renderModal({ h5ad_load: [false], datasets: { pbmc3k: true }, rds_load: [true] });
  fireEvent.click(screen.getByText('More sources and options'));
  expect(await screen.findByText(/does not have the SeuratDisk R package/)).toBeInTheDocument();
  expect(screen.getByText('H5AD / H5Seurat').closest('button')).toBeDisabled();
  expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
});

it('keeps H5AD offered when the server has SeuratDisk', async () => {
  renderModal({ h5ad_load: [true], datasets: { pbmc3k: true }, rds_load: [true] });
  fireEvent.click(screen.getByText('More sources and options'));
  expect(await screen.findByText('AnnData (.h5ad) or .h5seurat files. Needs the SeuratDisk R package.')).toBeInTheDocument();
  expect(screen.getByText('H5AD / H5Seurat').closest('button')).not.toBeDisabled();
});

it('keeps what was typed in a starting filter and flags it instead of rewriting it', async () => {
  renderModal({ h5ad_load: [true], datasets: { pbmc3k: true }, rds_load: [true] });
  fireEvent.click(screen.getByText('More sources and options'));
  const field = await screen.findByRole('textbox', { name: 'Minimum genes per cell' });
  fireEvent.change(field, { target: { value: '-5abc' } });
  expect(field).toHaveValue('-5abc');
  expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number from 0 to 100,000');
  fireEvent.change(field, { target: { value: '250' } });
  expect(field).toHaveValue('250');
  expect(field).toHaveAttribute('aria-invalid', 'false');
});
