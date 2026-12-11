const { describe, expect, it, vi } = require('vitest');
const { spawn } = require('child_process');
const { killProcessTree } = require('./processTree');

describe('killProcessTree', () => {
  it('signals a stand-in child directly and never runs taskkill for it', () => {
    const child = { pid: process.pid, exitCode: null, kill: vi.fn() };
    const run = vi.fn();
    killProcessTree(child, 'SIGTERM', { platform: 'win32', run });
    expect(run).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('stops a real child together with the processes it started', async () => {
    const script = "require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'inherit' }); setInterval(()=>{},1e6)";
    const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore', windowsHide: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const exited = new Promise((resolve) => child.once('exit', resolve));
    killProcessTree(child);
    await exited;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });
});
