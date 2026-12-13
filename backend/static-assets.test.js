import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const express = require('express');
const { createStaticAssets, acceptsEncoding } = require('./staticAssets');

let dir, server, base;
const js = 'console.log("hello");\n'.repeat(200);

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-assets-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><p>app</p>');
  fs.writeFileSync(path.join(dir, 'assets', 'app-abc.js'), js);
  fs.writeFileSync(path.join(dir, 'assets', 'app-abc.js.br'), zlib.brotliCompressSync(js));
  fs.writeFileSync(path.join(dir, 'assets', 'app-abc.js.gz'), zlib.gzipSync(js));
  fs.writeFileSync(path.join(dir, 'assets', 'plain-def.css'), 'body{}');
  const app = express();
  app.use(...createStaticAssets(dir));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

// fetch() decodes compressed bodies itself, so ask for raw bytes via http.
function get(url, headers = {}) {
  const http = require('node:http');
  return new Promise((resolve, reject) => {
    http.get(base + url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

describe('static assets', () => {
  it('sends the brotli copy when accepted, with immutable caching', async () => {
    const { res, body } = await get('/assets/app-abc.js', { 'accept-encoding': 'gzip, br' });
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers.vary).toMatch(/Accept-Encoding/);
    expect(zlib.brotliDecompressSync(body).toString()).toBe(js);
  });

  it('falls back to gzip, then to the plain file', async () => {
    const gz = await get('/assets/app-abc.js', { 'accept-encoding': 'gzip' });
    expect(gz.res.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(gz.body).toString()).toBe(js);
    const plain = await get('/assets/app-abc.js', { 'accept-encoding': 'br;q=0, identity' });
    expect(plain.res.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString()).toBe(js);
    expect(plain.res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('serves files without compressed copies and keeps index.html revalidating', async () => {
    const css = await get('/assets/plain-def.css', { 'accept-encoding': 'br' });
    expect(css.res.statusCode).toBe(200);
    expect(css.res.headers['content-encoding']).toBeUndefined();
    const index = await get('/index.html');
    expect(index.res.headers['cache-control']).toBe('no-cache');
  });

  it('does not leave the assets folder', async () => {
    const { res } = await get('/assets/..%2findex.html', { 'accept-encoding': 'br' });
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('parses accept-encoding weights', () => {
    expect(acceptsEncoding('gzip, deflate, br', 'br')).toBe(true);
    expect(acceptsEncoding('br;q=0', 'br')).toBe(false);
    expect(acceptsEncoding('BR;q=0.5', 'br')).toBe(true);
    expect(acceptsEncoding('', 'gzip')).toBe(false);
  });
});
