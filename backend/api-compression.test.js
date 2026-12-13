import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import http from 'node:http';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const express = require('express');
const { apiCompression } = require('./apiCompression');

const big = { x: Array.from({ length: 2000 }, (_, i) => i / 7) };
let server, base;

function start(env) {
  const app = express();
  app.use(apiCompression({ env }));
  app.get('/json', (req, res) => res.json(big));
  app.get('/small', (req, res) => res.json({ ok: true }));
  app.get('/file', (req, res) => res.type('application/octet-stream').send(Buffer.alloc(10000, 1)));
  return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

function get(path, port) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers: { 'accept-encoding': 'gzip' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

beforeAll(async () => { server = await start({}); base = server.address().port; });
afterAll(() => new Promise((resolve) => server.close(resolve)));

describe('API compression', () => {
  it('gzips large JSON', async () => {
    const { res, body } = await get('/json', base);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(zlib.gunzipSync(body).toString())).toEqual(big);
  });

  it('leaves small JSON and non-JSON bodies alone', async () => {
    expect((await get('/small', base)).res.headers['content-encoding']).toBeUndefined();
    expect((await get('/file', base)).res.headers['content-encoding']).toBeUndefined();
  });

  it('is off for the desktop built-in server', async () => {
    const desktop = await start({ CAIRN_DESKTOP_BUILT_IN: '1' });
    try {
      const { res } = await get('/json', desktop.address().port);
      expect(res.headers['content-encoding']).toBeUndefined();
    } finally {
      await new Promise((resolve) => desktop.close(resolve));
    }
  });
});
