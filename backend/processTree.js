'use strict';

const { ChildProcess, spawnSync } = require('child_process');

// On Windows, R\bin\Rscript.exe is a launcher that starts the real R through
// cmd.exe, so killing the launcher leaves R running and holding its port.
// Stop the whole tree there; elsewhere a signal to the child is enough.
function killProcessTree(child, signal = 'SIGTERM', { platform = process.platform, run = spawnSync } = {}) {
  if (!child || (child.exitCode !== null && child.exitCode !== undefined)) return;
  if (platform === 'win32' && child instanceof ChildProcess && Number.isInteger(child.pid)) {
    const result = run('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    if (result && result.status === 0) return;
  }
  try { child.kill(signal); } catch { /* already gone */ }
}

module.exports = { killProcessTree };
