import { describe, it, expect } from 'vitest';

const http = require('http');
const { storageKeysInBody } = require('./runners/remoteCompute');
const { closeHttpServer } = require('./webShutdown');
const config = require('./config');

describe('files a runner must fetch for an R call', () => {
  it('finds input keys nested in sample lists and skips outputs', () => {
    const body = {
      params: {
        samples: [
          { input_storage_key: 'projects/p/datasets/ds_a/input.h5' },
          { input_storage_key: 'projects/p/datasets/ds_b/input.h5' },
        ],
        checkpoint_storage_keys: ['projects/p/checkpoints/ck_1/object.rds'],
      },
      output_storage_key: 'projects/p/checkpoints/ck_2/object.rds',
      note: 'projects/p/datasets/ds_c/input.h5',
    };
    expect([...storageKeysInBody(body)].sort()).toEqual([
      'projects/p/checkpoints/ck_1/object.rds',
      'projects/p/datasets/ds_a/input.h5',
      'projects/p/datasets/ds_b/input.h5',
    ]);
    expect([...storageKeysInBody(null)]).toEqual([]);
  });
});

describe('compute mode in the config summary', () => {
  it('reports runner mode without requiring server R', () => {
    const before = process.env.CAIRN_COMPUTE_MODE;
    try {
      process.env.CAIRN_COMPUTE_MODE = 'runner';
      expect(config.summary()).toMatchObject({ computeMode: 'runner', rRuntimeMode: 'none' });
      process.env.CAIRN_COMPUTE_MODE = 'sideways';
      expect(config.summary().computeMode).toBe('invalid');
    } finally {
      if (before === undefined) delete process.env.CAIRN_COMPUTE_MODE;
      else process.env.CAIRN_COMPUTE_MODE = before;
    }
  });
});

describe('closing the web server', () => {
  it('closes promptly even with an idle keep-alive client', async () => {
    const server = http.createServer((req, res) => res.end('ok'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const agent = new http.Agent({ keepAlive: true });
    const { port } = server.address();
    await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, agent }, (res) => { res.resume(); res.on('end', resolve); }).on('error', reject));
    const started = Date.now();
    await closeHttpServer(server, { sweepMs: 20 });
    expect(Date.now() - started).toBeLessThan(2000);
    agent.destroy();
  });
});
