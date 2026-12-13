'use strict';

// Serves the built frontend. Vite writes content-hashed files under assets/,
// so those are cached for a year; everything else (index.html) revalidates.
// When the build left .br/.gz copies next to a file (vite precompress plugin),
// a client that accepts them gets the smaller file without the server
// compressing on every request.

const fs = require('fs');
const path = require('path');
const express = require('express');

const ENCODINGS = [
  { token: 'br', ext: '.br' },
  { token: 'gzip', ext: '.gz' },
];

function acceptsEncoding(header, token) {
  return String(header || '')
    .split(',')
    .map((part) => part.trim().split(';'))
    .some(([name, ...params]) => name.trim().toLowerCase() === token
      && !params.some((param) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(param)));
}

function createStaticAssets(distPath, { express: expressLib = express } = {}) {
  const root = path.resolve(distPath);
  const assetsRoot = path.join(root, 'assets');
  const precompressed = new Map();

  function variantsFor(file) {
    if (!precompressed.has(file)) {
      precompressed.set(file, ENCODINGS.filter(({ ext }) => {
        try { return fs.statSync(file + ext).isFile(); } catch { return false; }
      }));
    }
    return precompressed.get(file);
  }

  function setCacheHeaders(res, filePath) {
    if (path.resolve(filePath).startsWith(assetsRoot + path.sep)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }

  function precompressedAssets(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let relative;
    try { relative = decodeURIComponent(req.path); } catch { return next(); }
    if (!relative.startsWith('/assets/') || relative.includes('\0')) return next();
    const file = path.resolve(root, '.' + relative);
    if (!file.startsWith(assetsRoot + path.sep)) return next();
    const variants = variantsFor(file);
    if (variants.length === 0) return next();
    const chosen = variants.find(({ token }) => acceptsEncoding(req.headers['accept-encoding'], token));
    res.vary('Accept-Encoding');
    if (!chosen) return next();
    res.setHeader('Content-Encoding', chosen.token);
    res.type(path.extname(file));
    return res.sendFile(file + chosen.ext, {
      headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
      lastModified: true,
    }, (error) => {
      if (error && !res.headersSent) {
        res.removeHeader('Content-Encoding');
        next();
      } else if (error) {
        next(error);
      }
    });
  }

  return [
    precompressedAssets,
    expressLib.static(root, { setHeaders: setCacheHeaders }),
  ];
}

module.exports = { createStaticAssets, acceptsEncoding };
