import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ComputeRunners from './ComputeRunners';

const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });

afterEach(() => { vi.unstubAllGlobals(); delete window.desktopShell; window.history.replaceState(null, '', '/'); });

it('keeps the command-line steps folded away and points to the desktop app', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ runners: [], computeMode: 'hybrid' })));
  render(<ComputeRunners isActive />);
  expect(await screen.findByText('Connect a computer')).toBeInTheDocument();
  expect(screen.getByText(/Open the desktop app on that computer/)).toBeInTheDocument();
  expect(screen.getByText('No desktop app? Connect with a terminal command').closest('details')).not.toHaveAttribute('open');
});

it('asks to approve a code the desktop app opened, and makes that computer the default', async () => {
  window.history.replaceState(null, '', '/?pair=ABCD-1234');
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    calls.push([String(url), options.method || 'GET']);
    if (String(url).endsWith('/api/runners/pair')) return json({ runner: { id: 'runner_x', name: 'laptop', isDefault: false } }, 201);
    if (String(url).endsWith('/api/runners/default')) return json({ defaultRunnerId: 'runner_x' });
    return json({ runners: [], computeMode: 'hybrid' });
  }));
  render(<ComputeRunners isActive />);
  expect(await screen.findByText('Approve this computer')).toBeInTheDocument();
  expect(screen.getByLabelText('Code')).toHaveValue('ABCD-1234');
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(screen.getByText(/Connected "laptop"/)).toBeInTheDocument());
  expect(calls).toContainEqual([expect.stringContaining('/api/runners/default'), 'PUT']);
});

it('connects the desktop app\'s own computer without a click, but asks first for any other code', async () => {
  const posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (String(url).endsWith('/api/runners/pair')) {
      posted.push(JSON.parse(options.body).code);
      return json({ runner: { id: 'runner_x', name: 'laptop', isDefault: true } }, 201);
    }
    return json({ runners: [], computeMode: 'runner' });
  }));
  window.desktopShell = { pendingPairCode: vi.fn(async () => 'ABCD1234') };

  window.history.replaceState(null, '', '/?pair=ABCD-1234');
  const own = render(<ComputeRunners isActive />);
  expect(await screen.findByText(/Connected "laptop"/)).toBeInTheDocument();
  expect(posted).toEqual(['ABCD-1234']);
  own.unmount();

  // A link carrying some other runner's code waits for the person to approve it.
  window.history.replaceState(null, '', '/?pair=WXYZ-9876');
  render(<ComputeRunners isActive />);
  expect(await screen.findByText('Approve this computer')).toBeInTheDocument();
  await waitFor(() => expect(window.desktopShell.pendingPairCode).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  expect(posted).toEqual(['ABCD-1234']);
});

it('says when a computer was connected again', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/api/runners/pair')
    ? json({ runner: { id: 'runner_x', name: 'laptop', isDefault: true, reconnected: true } }, 201)
    : json({ runners: [], computeMode: 'hybrid' }))));
  render(<ComputeRunners isActive />);
  fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'ABCD-1234' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByText(/Connected "laptop" again\. .*versions and files saved on it can be opened/)).toBeInTheDocument();
});

it('counts missing code characters and drops a failed attempt once the code is edited', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/api/runners/pair')
    ? json({ error: 'That code is wrong or has expired. Start pairing again on the runner.' }, 400)
    : json({ runners: [], computeMode: 'hybrid' }))));
  render(<ComputeRunners isActive />);
  const input = await screen.findByLabelText('Code');
  fireEvent.change(input, { target: { value: 'abc' } });
  expect(screen.getByText('5 more characters to go.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  fireEvent.change(input, { target: { value: 'zzzz-9999' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByText(/wrong or has expired/)).toBeInTheDocument();
  fireEvent.change(input, { target: { value: 'ZZZZ-999' } });
  expect(screen.queryByText(/wrong or has expired/)).not.toBeInTheDocument();
});

it('warns that runs will stop before disconnecting, then drops the note that it was connected', async () => {
  const runner = { id: 'runner_x', name: 'laptop', isDefault: true, online: true };
  let runners = [];
  const confirm = vi.fn(() => true);
  vi.stubGlobal('confirm', confirm);
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (String(url).endsWith('/api/runners/pair')) { runners = [runner]; return json({ runner }, 201); }
    if (options.method === 'DELETE') { runners = []; return json(null, 204); }
    return json({ runners, computeMode: 'hybrid' });
  }));
  render(<ComputeRunners isActive />);
  fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'ABCD-1234' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByText(/Connected "laptop"/)).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect laptop' }));
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/^Disconnect "laptop"\? Any analysis running or waiting on it will stop\. Saved versions .* cannot be opened until you connect it again/));
  await waitFor(() => expect(screen.queryByText(/Connected "laptop"/)).not.toBeInTheDocument());
});
