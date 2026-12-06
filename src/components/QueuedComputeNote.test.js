import { describe, expect, it } from 'vitest';
import { queuedComputeMessage } from './QueuedComputeNote';

describe('queuedComputeMessage', () => {
  it('names an offline computer', () => {
    expect(queuedComputeMessage({ where: 'runner', status: 'unavailable', runnerName: 'lab-laptop' }, 0))
      .toMatch(/Waiting for "lab-laptop", which is not running analyses/);
  });
  it('says when the server R is unavailable', () => {
    expect(queuedComputeMessage({ where: 'server', status: 'unavailable' }, 0)).toMatch(/R on the server/);
  });
  it('stays quiet for a short wait and explains a long one', () => {
    expect(queuedComputeMessage({ where: 'server', status: 'ready' }, 5000)).toBeNull();
    expect(queuedComputeMessage({ where: 'server', status: 'ready' }, 45000)).toMatch(/free worker/);
  });
});
