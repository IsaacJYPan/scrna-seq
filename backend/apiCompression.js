'use strict';

// Compress JSON responses (plot coordinates, tables, run lists), including JSON
// relayed from R. Files, images and downloads are left alone: they are either
// already compressed or streamed. The desktop app's built-in server is reached
// over loopback, where compressing only costs CPU.

const compression = require('compression');

function isJsonResponse(res) {
  return /^application\/(?:[\w.+-]+\+)?json\b/i.test(String(res.getHeader('Content-Type') || ''));
}

function apiCompression({ env = process.env } = {}) {
  if (env.CAIRN_DESKTOP_BUILT_IN === '1') return (req, res, next) => next();
  return compression({
    threshold: 2048,
    filter: (req, res) => isJsonResponse(res) && compression.filter(req, res),
  });
}

module.exports = { apiCompression, isJsonResponse };
