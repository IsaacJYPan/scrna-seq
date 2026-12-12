import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
const { plotSpy, saveSpy } = vi.hoisted(() => ({ plotSpy: vi.fn(), saveSpy: vi.fn() }));
vi.mock('../components/Plot', () => ({ default: props => { plotSpy(props); return <div data-testid="dot-result" />; },
  getPlotHoverStyle: theme => ({ theme }) }));
vi.mock('../components/FigureSavePanel', () => ({ default: props => { saveSpy(props); return null; } }));
import DotPlot from './DotPlot';
it('handles a single-gene response and exports the plotted data even when the pending selection changes', async () => {
  const callApi = vi.fn(async () => ({ genes: 'CD3E', clusters: ['0', '1'], avg_expr: [1, 2], pct_expr: [0.5, 1] }));
  render(<DotPlot datasetInfo={{ id: 'ao_dot' }} pipelineState={{ cluster: true }} callApi={callApi} theme="light" />);
  const input = screen.getByRole('textbox', { name: 'Add gene to dot plot' });
  fireEvent.change(input, { target: { value: 'CD3E' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Plot', exact: true }));
  await screen.findByTestId('dot-result');
  expect(plotSpy.mock.calls.at(-1)[0].data[0]).toEqual(expect.objectContaining({
    x: ['0', '1'], y: ['CD3E', 'CD3E'], customdata: [50, 100],
    hovertemplate: '<b>%{y}</b><br>Cluster: %{x}<br>Average expression: %{marker.color:.2f}<br>Cells expressing: %{customdata:.1f}%<extra></extra>',
    marker: expect.objectContaining({ color: [1, 2], size: [14, 28] }),
  }));
  expect(plotSpy.mock.calls.at(-1)[0].layout.hoverlabel).toEqual({ theme: 'light' });
  fireEvent.change(input, { target: { value: 'MS4A1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add', exact: true }));
  expect(screen.getByRole('status')).toHaveTextContent('last plotted gene set');
  fireEvent.click(screen.getByRole('button', { name: 'Save figure' }));
  expect(saveSpy.mock.calls.at(-1)[0].baseParams.features).toEqual(['CD3E']);
  expect(callApi).toHaveBeenCalledTimes(1);
});

it('splits a pasted marker list into one gene per chip', async () => {
  const callApi = vi.fn(async () => ({ genes: ['CD3E', 'MS4A1', 'CD14'], clusters: ['0'], avg_expr: [[1], [1], [1]], pct_expr: [[1], [1], [1]] }));
  render(<DotPlot datasetInfo={{ id: 'ao_dot' }} pipelineState={{ cluster: true }} callApi={callApi} theme="light" />);
  const input = screen.getByRole('textbox', { name: 'Add gene to dot plot' });
  fireEvent.change(input, { target: { value: 'CD3E, MS4A1  CD14,CD3E' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Plot', exact: true }));
  await screen.findByTestId('dot-result');
  expect(callApi.mock.calls[0][0]).toBe('/dot-plot?genes=CD3E%2CMS4A1%2CCD14');
});

it('says the saved version is reopening instead of asking for clustering', () => {
  const props = { datasetInfo: { id: 'ao_reopen' }, pipelineState: {}, callApi: vi.fn(), theme: 'light' };
  const { rerender } = render(<DotPlot {...props} liveReopening />);
  expect(screen.getByText('Reopening your saved version')).toBeInTheDocument();
  expect(screen.queryByText('Run clustering first')).not.toBeInTheDocument();
  rerender(<DotPlot {...props} />);
  expect(screen.getByText('Run clustering first')).toBeInTheDocument();
});
