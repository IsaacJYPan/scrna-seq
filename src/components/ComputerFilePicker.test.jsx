import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ComputerFilePicker from './ComputerFilePicker';

afterEach(() => { delete window.electronAPI; });

describe('ComputerFilePicker', () => {
  it('lists files in shared folders and reports the chosen one', async () => {
    window.electronAPI = { listComputerFiles: vi.fn().mockResolvedValue({
      computer: { name: 'dana-laptop' },
      folders: [{ id: 0, name: 'sequencing' }],
      files: [{ folderId: 0, folderName: 'sequencing', relativePath: 'run1/sample.h5', name: 'sample.h5', sizeBytes: 3 * 1024 ** 3 }],
    }) };
    const onSelect = vi.fn();
    render(<ComputerFilePicker projectId="p1" extensions={['.h5']} selected={null} onSelect={onSelect} />);
    fireEvent.click(await screen.findByRole('radio'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ relativePath: 'run1/sample.h5' }));
    expect(screen.getByText('3.0 GB')).toBeTruthy();
    expect(window.electronAPI.listComputerFiles).toHaveBeenCalledWith('p1', ['.h5']);
  });

  it('explains how to share a folder when none is shared', async () => {
    window.electronAPI = { listComputerFiles: vi.fn().mockResolvedValue({ computer: { name: 'dana-laptop' }, folders: [], files: [] }) };
    render(<ComputerFilePicker projectId="p1" extensions={['.h5']} selected={null} onSelect={() => {}} />);
    expect(await screen.findByText(/allow-folder/)).toBeTruthy();
    expect(screen.getByText(/"dana-laptop"/)).toBeTruthy();
  });

  it('shows why the computer could not be asked', async () => {
    window.electronAPI = { listComputerFiles: vi.fn().mockRejectedValue(new Error('Your computer is offline. Start the runner there and try again.')) };
    render(<ComputerFilePicker projectId="p1" selected={null} onSelect={() => {}} />);
    expect(await screen.findByText(/offline/)).toBeTruthy();
  });
});
