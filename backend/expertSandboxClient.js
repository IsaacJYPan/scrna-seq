'use strict';

const http = require('http');
const https = require('https');
const { isTrustedExpertRSandboxUrl } = require('./expertR');
const { MAX_ENVIRONMENT_BYTES, validateEnvironmentManifest } = require('./rEnvironment');

const SAFE_SCRIPT_EXPLANATIONS = new Set([
  'The R script exceeded the per-run output storage limit.',
  'The R script could not be parsed. Check its syntax and line endings.',
  'A requested R package is not included in the approved package profile.',
  'The R script referenced an object or function that is not available.',
  'The R script could not find a selected input file.',
  'The R script stopped with an error. Check input names, columns, and function arguments.',
  'The R run ran out of memory. Use a smaller object or fewer cells, or ask the operator to raise the per-run memory limit.',
]);

function codedError(code, message, { publicSafe = false } = {}) {
  const error = new Error(message); error.code = code;
  if (publicSafe) Object.defineProperty(error, 'publicSafeHandlerError', { value: true });
  return error;
}

function createExpertSandboxClient({ baseUrl, token, timeoutMs = 780000 } = {}) {
  if (!isTrustedExpertRSandboxUrl(baseUrl)) {
    throw new Error('Expert R sandbox client configuration is invalid.');
  }
  const url = new URL('/run', baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || !/^[0-9a-f]{64}$/.test(String(token || ''))) {
    throw new Error('Expert R sandbox client configuration is invalid.');
  }
  const transport = url.protocol === 'https:' ? https : http;
  // A signal that aborts closes the request; the broker then removes the
  // run's container, so a stopped job does not keep computing.
  return (input, { signal } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(codedError('JOB_CANCELED', 'The job was canceled.'));
    const encoded = Buffer.from(JSON.stringify(input), 'utf8');
    if (encoded.length > 65536) return reject(codedError('EXPERT_R_REQUEST_TOO_LARGE', 'Expert R request is too large.'));
    const request = transport.request(url, {
      method: 'POST', timeout: timeoutMs,
      headers: {
        Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        'Content-Length': encoded.length,
      },
    }, (response) => {
      const chunks = []; let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 256 * 1024) request.destroy(codedError('EXPERT_R_RESPONSE_INVALID', 'Expert R response is invalid.'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(codedError('EXPERT_R_RESPONSE_INVALID', 'Expert R response is invalid.')); }
        if (response.statusCode === 422 && body?.code === 'EXPERT_R_SCRIPT_FAILED'
            && SAFE_SCRIPT_EXPLANATIONS.has(body.explanation)) {
          const failure = codedError('EXPERT_R_SCRIPT_FAILED', body.explanation, { publicSafe: true });
          if (typeof body.consoleTail === 'string') failure.consoleTail = body.consoleTail.slice(-4000);
          return reject(failure);
        }
        if (response.statusCode === 503
            && body?.error === 'Expert R storage capacity is temporarily unavailable.') {
          return reject(codedError(
            'EXPERT_R_STORAGE_CAPACITY',
            'Expert R storage capacity is temporarily unavailable. Try again later.',
            { publicSafe: true }
          ));
        }
        if (response.statusCode === 409 && body?.code === 'R_ENVIRONMENT_MISMATCH') {
          return reject(codedError('R_ENVIRONMENT_MISMATCH', 'The exact R environment for this run is unavailable. Restore its pinned runtime image and package lock before retrying.', { publicSafe: true }));
        }
        if (response.statusCode !== 200 || !body || body.ok !== true) {
          return reject(codedError('EXPERT_R_SANDBOX_FAILED', 'Expert R sandbox failed.'));
        }
        resolve(body);
      });
    });
    request.on('timeout', () => request.destroy(codedError('EXPERT_R_TIMEOUT', 'Expert R sandbox timed out.')));
    request.on('error', (error) => reject(error.code && (error.code === 'JOB_CANCELED' || String(error.code).startsWith('EXPERT_R_') || String(error.code).startsWith('R_ENVIRONMENT_'))
      ? error : codedError('EXPERT_R_UNAVAILABLE', 'Expert R sandbox is unavailable.')));
    if (signal) {
      const abort = () => request.destroy(codedError('JOB_CANCELED', 'The job was canceled.'));
      signal.addEventListener('abort', abort, { once: true });
      request.on('close', () => signal.removeEventListener('abort', abort));
    }
    request.end(encoded);
  });
}

function getExpertREnvironment({ baseUrl = process.env.EXPERT_R_SANDBOX_URL, token = process.env.EXPERT_R_SANDBOX_TOKEN, timeoutMs = 2000 } = {}) {
  if (!isTrustedExpertRSandboxUrl(baseUrl) || !/^[0-9a-f]{64}$/.test(String(token || ''))) return Promise.reject(codedError('R_ENVIRONMENT_UNAVAILABLE', 'The exact R environment is unavailable.', { publicSafe: true }));
  return new Promise((resolve, reject) => {
    const url = new URL('/environment', baseUrl);
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.get(url, { headers: { Authorization: `Bearer ${token}` } }, response => {
      let size = 0; const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_ENVIRONMENT_BYTES) request.destroy(codedError('R_ENVIRONMENT_INVALID', 'The recorded R environment is too large.', { publicSafe: true }));
        else chunks.push(chunk);
      });
      response.on('error', () => reject(codedError('R_ENVIRONMENT_UNAVAILABLE', 'The exact R environment is unavailable.', { publicSafe: true })));
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(codedError('R_ENVIRONMENT_UNAVAILABLE', 'The exact R environment is unavailable.', { publicSafe: true }));
        try { resolve(validateEnvironmentManifest(JSON.parse(Buffer.concat(chunks).toString('utf8')))); }
        catch { reject(codedError('R_ENVIRONMENT_INVALID', 'The recorded R environment is invalid.', { publicSafe: true })); }
      });
    });
    const deadline = setTimeout(() => request.destroy(codedError('R_ENVIRONMENT_UNAVAILABLE', 'The exact R environment is unavailable.', { publicSafe: true })), timeoutMs);
    deadline.unref?.(); request.on('close', () => clearTimeout(deadline));
    request.on('error', error => reject(error.code?.startsWith('R_ENVIRONMENT_') ? error : codedError('R_ENVIRONMENT_UNAVAILABLE', 'The exact R environment is unavailable.', { publicSafe: true })));
  });
}
module.exports = { createExpertSandboxClient, getExpertREnvironment };
