import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
vi.mock('../components/IntegrationJobPanel', () => ({ default: () => <div>Anchor integration job</div> }));
import BatchIntegration from './BatchIntegration';

const props = {
  datasetInfo: { cells: 100 }, userEmail: 'integrate@test.local', objectId: 'ao_integrate',
  sessionReady: false, callApi: vi.fn(), openProvenance: vi.fn(), setActiveTab: vi.fn(),
  deploymentPolicy: { legacyLiveMutationToolsEnabled: false },
};

it('asks for PCA first, since Harmony corrects the PCA embedding', () => {
  render(<BatchIntegration {...props} pipelineState={{ normalize: true }} />);
  expect(screen.getByRole('heading', { name: 'Run PCA first' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go to PCA' }));
  expect(props.setActiveTab).toHaveBeenCalledWith('pca');
});

it('runs Harmony live and offers anchor integration as a background job', () => {
  render(<BatchIntegration {...props} pipelineState={{ normalize: true, pca: true }} />);
  expect(screen.getByRole('button', { name: /Run Integration/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /CCA \/ Anchors/ }));
  expect(screen.getByText('Anchor integration job')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Back to Harmony integration' }));
  expect(screen.getByRole('button', { name: /Run Integration/ })).toBeInTheDocument();
});
