import { describe, expect, it } from 'vitest';
import { canOfferServerRun, queuedComputeMessage } from './QueuedComputeNote';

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
  it('does not blame another run when no worker has ever connected', () => {
    const message = queuedComputeMessage({ where: 'server', status: 'unknown', updatedAt: null }, 45000);
    expect(message).toMatch(/None has connected/);
    expect(message).not.toMatch(/another run/);
  });
});

describe('canOfferServerRun', () => {
  const offline = { where: 'runner', status: 'unavailable', serverCanRun: true };
  const job = { id: 'job_1', jobType: 'seurat.pipeline.v1', runnerId: 'runner_1', analysisObjectId: 'ao_1' };
  it('offers the server for a new pipeline run waiting for an offline computer', () => {
    expect(canOfferServerRun(offline, job)).toBe(true);
  });
  it('does not offer it for other runs, or when the server has no R', () => {
    expect(canOfferServerRun({ ...offline, serverCanRun: false }, job)).toBe(false);
    expect(canOfferServerRun(offline, { ...job, jobType: 'deg.find_markers.v1' })).toBe(false);
    expect(canOfferServerRun({ ...offline, status: 'ready' }, job)).toBe(false);
    expect(canOfferServerRun(offline, { ...job, runnerId: null })).toBe(false);
  });
});
