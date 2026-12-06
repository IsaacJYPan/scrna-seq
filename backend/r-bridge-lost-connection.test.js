import { describe, it, expect } from 'vitest';

const http = require('http');
const net = require('net');
const { createDefaultRCaller } = require('./rWorkerBridge');
const { isIndeterminateRExecutionFailure, definiteRFailureFrom } = require('./jobs/jobErrors');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

describe('R connection lost while a job runs', () => {
  it('marks a reset from the R process as a handler that is gone', async () => {
    const server = http.createServer((req) => { req.socket.destroy(); });
    const port = await listen(server);
    try {
      const callR = createDefaultRCaller({ port, token: 't' });
      await expect(callR({ method: 'GET', path: '/health' }))
        .rejects.toMatchObject({ code: 'R_UNREACHABLE', rHandlerReturned: true });
    } finally {
      server.close();
    }
  });

  it('marks a refused connection as a handler that never ran', async () => {
    const probe = net.createServer();
    const port = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));
    const callR = createDefaultRCaller({ port, token: 't' });
    await expect(callR({ method: 'GET', path: '/health' }))
      .rejects.toMatchObject({ code: 'R_UNREACHABLE', rHandlerReturned: true });
  });

  it('treats a settled lost-R failure as definite, not as one to wait out', () => {
    const lost = Object.assign(new Error('R runtime is unreachable.'), { code: 'R_UNREACHABLE', rSideEffectsPossible: true });
    expect(isIndeterminateRExecutionFailure(lost)).toBe(true);
    expect(isIndeterminateRExecutionFailure(definiteRFailureFrom(lost))).toBe(false);
  });
});
