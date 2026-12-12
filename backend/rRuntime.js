'use strict';

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');

const DEFAULT_R_PORT = 8000;
const MIN_EXTERNAL_TOKEN_LENGTH = 32;
const STORAGE_PROBE_PREFIX = '.cairn-worker-storage-probe-';
const STORAGE_PROBE_CONTENT = 'cairn-shared-storage-v1\n';

function trimmed(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function isLoopbackHost(hostname) {
  const h = trimmed(hostname).toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function isPrivateIpLiteral(hostname) {
  const h = trimmed(hostname).toLowerCase().replace(/^\[|\]$/g, '');
  const family = net.isIP(h);
  if (family === 4) {
    const octets = h.split('.').map(Number);
    if (octets[0] === 10 || octets[0] === 127) return true;
    if (octets[0] === 192 && octets[1] === 168) return true;
    if (octets[0] === 169 && octets[1] === 254) return true;
    return octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31;
  }
  if (family === 6) {
    return h === '::1' || h.startsWith('fc') || h.startsWith('fd')
      || /^fe[89ab][0-9a-f]:/.test(h);
  }
  return false;
}

function allowedRHosts(env = {}) {
  return new Set(trimmed(env.R_BACKEND_ALLOWED_HOSTS)
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean));
}

function parseRBackendUrl(raw, env = {}) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('R_BACKEND_URL must be a valid absolute URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('R_BACKEND_URL must use http:// or https://.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('R_BACKEND_URL must not contain credentials, a query, or a fragment.');
  }
  if (parsed.pathname && parsed.pathname !== '/') {
    throw new Error('R_BACKEND_URL must not contain a path.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!isLoopbackHost(host) && !isPrivateIpLiteral(host) && !allowedRHosts(env).has(host)) {
    throw new Error('R_BACKEND_URL host must be loopback/private or explicitly allowlisted by R_BACKEND_ALLOWED_HOSTS.');
  }
  parsed.pathname = '';
  return parsed;
}

function resolveRRuntimeConfig(env = process.env, options = {}) {
  const modeRaw = trimmed(env.R_RUNTIME_MODE).toLowerCase();
  const mode = modeRaw || (trimmed(env.R_BACKEND_URL) ? 'external' : 'owned');
  if (mode !== 'owned' && mode !== 'external') {
    throw new Error('R_RUNTIME_MODE must be "owned" or "external".');
  }
  if (options.role === 'worker' && mode !== 'external') {
    throw new Error('The standalone worker requires R_RUNTIME_MODE=external so web and worker share one private R service.');
  }

  const configuredPort = Number(trimmed(env.PLUMBER_PORT) || DEFAULT_R_PORT);
  if (!Number.isInteger(configuredPort) || configuredPort <= 0 || configuredPort > 65535) {
    throw new Error('PLUMBER_PORT must be an integer between 1 and 65535.');
  }
  const defaultUrl = `http://127.0.0.1:${configuredPort}`;
  const url = parseRBackendUrl(trimmed(env.R_BACKEND_URL) || defaultUrl, env);
  const insecurePrivateHttpAllowed = env.R_BACKEND_ALLOW_INSECURE_PRIVATE_HTTP === 'true';
  if (trimmed(env.NODE_ENV).toLowerCase() === 'production'
      && mode === 'external'
      && url.protocol !== 'https:'
      && !isLoopbackHost(url.hostname)
      && !insecurePrivateHttpAllowed) {
    throw new Error(
      'Production R_BACKEND_URL must use HTTPS outside loopback; set '
      + 'R_BACKEND_ALLOW_INSECURE_PRIVATE_HTTP=true only for a reviewed encrypted service mesh.'
    );
  }
  const token = trimmed(env.R_API_TOKEN)
    || (mode === 'owned' ? crypto.randomBytes(32).toString('hex') : '');
  if (!token) {
    throw new Error('R_API_TOKEN is required when R_RUNTIME_MODE=external.');
  }
  if (mode === 'external' && token.length < MIN_EXTERNAL_TOKEN_LENGTH) {
    throw new Error(`R_API_TOKEN must be at least ${MIN_EXTERNAL_TOKEN_LENGTH} characters for an external R runtime.`);
  }
  if (/\r|\n/.test(token)) {
    throw new Error('R_API_TOKEN contains invalid characters.');
  }

  const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
  return Object.freeze({
    mode,
    baseUrl: url.origin,
    protocol: url.protocol,
    hostname: url.hostname,
    port,
    token,
  });
}

const DEFAULT_R_COMPUTE_PORT = 8100;

// Background jobs may run in their own R process so a long analysis never
// queues the interactive R that serves the browser. Jobs that read a durable
// checkpoint or a dataset file run there; jobs that act on a user's live
// interactive session (reattach, save, inspect) stay on the interactive R.
//   R_COMPUTE_BACKEND_URL      an R service the worker uses for jobs
//   R_COMPUTE_RUNTIME_MODE     "owned": each worker slot starts its own R
//                              "shared" (default): jobs use the interactive R
// Both R services authenticate with the same R_API_TOKEN.
function resolveRComputeConfig(env = process.env, options = {}) {
  const url = trimmed(env.R_COMPUTE_BACKEND_URL);
  const modeRaw = trimmed(env.R_COMPUTE_RUNTIME_MODE).toLowerCase();
  const mode = url ? 'external' : (modeRaw || 'shared');
  if (!['shared', 'owned', 'external'].includes(mode)) {
    throw new Error('R_COMPUTE_RUNTIME_MODE must be "shared", "owned", or "external".');
  }
  if (mode === 'shared') return null;
  const token = trimmed(options.token || env.R_API_TOKEN);
  if (!token) throw new Error('R_API_TOKEN is required for a separate compute R runtime.');
  if (mode === 'external') {
    const parsed = parseRBackendUrl(url, env);
    if (trimmed(env.NODE_ENV).toLowerCase() === 'production' && parsed.protocol !== 'https:'
        && !isLoopbackHost(parsed.hostname) && env.R_BACKEND_ALLOW_INSECURE_PRIVATE_HTTP !== 'true') {
      throw new Error('Production R_COMPUTE_BACKEND_URL must use HTTPS outside loopback.');
    }
    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    return Object.freeze({ mode, baseUrl: parsed.origin, protocol: parsed.protocol, hostname: parsed.hostname, port, token });
  }
  const basePort = Number(trimmed(env.R_COMPUTE_PORT) || DEFAULT_R_COMPUTE_PORT);
  const slot = Number.isInteger(options.slot) && options.slot > 0 ? options.slot : 1;
  const port = basePort + slot - 1;
  if (!Number.isInteger(basePort) || basePort <= 0 || port > 65535) {
    throw new Error('R_COMPUTE_PORT must be an integer between 1 and 65535.');
  }
  return Object.freeze({
    mode, baseUrl: `http://127.0.0.1:${port}`, protocol: 'http:', hostname: '127.0.0.1', port, token,
  });
}

// Explicit environment boundary for a locally-owned R child. In particular, this
// excludes SESSION_SECRET, DATABASE_URL/PG*, cloud credentials, and unrelated
// operator secrets from the scientific runtime.
const R_CHILD_OS_ENV_ALLOWLIST = Object.freeze([
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'R_HOME', 'R_USER', 'R_LIBS', 'R_LIBS_USER', 'R_LIBS_SITE',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
]);
const R_SESSION_LIMIT_ENV_NAMES = Object.freeze([
  'R_MAX_ACTIVE_SESSIONS',
  'R_MAX_ACTIVE_SESSIONS_PER_USER',
  'R_MAX_ACTIVE_SESSION_BYTES',
  'R_MAX_ACTIVE_SESSION_BYTES_PER_USER',
  'R_MAX_ACTIVE_SESSION_BYTES_PER_SESSION',
  'R_MAX_PUBLIC_OBJECT_BYTES',
  'R_SESSION_IDLE_MINUTES',
]);

const GIB = 1024 ** 3;
const OWNED_R_MEMORY_SHARES = Object.freeze([
  ['R_MAX_ACTIVE_SESSION_BYTES_PER_SESSION', 0.4, GIB],
  ['R_MAX_ACTIVE_SESSION_BYTES_PER_USER', 0.5, 2 * GIB],
  ['R_MAX_ACTIVE_SESSION_BYTES', 0.6, 4 * GIB],
  // Interactive views of one analysis; the same share as one live session.
  ['R_MAX_PUBLIC_OBJECT_BYTES', 0.4, 512 * 1024 ** 2],
]);

function buildRChildEnv(env = process.env, options = {}) {
  const child = {};
  for (const name of R_CHILD_OS_ENV_ALLOWLIST) {
    if (env[name] !== undefined) child[name] = String(env[name]);
  }
  const storageRoot = path.resolve(options.storageRoot || env.STORAGE_ROOT || path.join(process.cwd(), 'data'));
  child.API_TOKEN = String(options.token || '');
  child.PLUMBER_PORT = String(options.port || DEFAULT_R_PORT);
  child.STORAGE_ROOT = storageRoot;
  child.ANALYSIS_ROOT = path.resolve(options.analysisRoot || process.cwd());
  child.NODE_ENV = trimmed(env.NODE_ENV) || 'development';
  for (const name of R_SESSION_LIMIT_ENV_NAMES) {
    const value = trimmed(env[name]);
    if (!value) continue;
    if (!/^[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error(`${name} must be a positive safe integer when set.`);
    }
    child[name] = value;
  }
  // The R service's fixed fallbacks (1 GiB per analysis) suit a shared server,
  // but a 75,000-cell study is several GiB in memory and could not be opened on
  // a researcher's own computer. When this process owns R and no byte limit was
  // configured, size the limits from the machine's memory instead.
  const totalMemoryBytes = Number(options.totalMemoryBytes) > 0 ? Number(options.totalMemoryBytes) : os.totalmem();
  for (const [name, share, floor] of OWNED_R_MEMORY_SHARES) {
    if (child[name]) continue;
    child[name] = String(Math.max(floor, Math.floor(totalMemoryBytes * share)));
  }
  if (env.ENABLE_R_TEST_DIAGNOSTICS === 'true' && child.NODE_ENV !== 'production') {
    child.ENABLE_R_TEST_DIAGNOSTICS = 'true';
    const delay = trimmed(env.R_TEST_SEURAT_DELAY_MS);
    if (/^[1-9][0-9]{0,5}$/.test(delay) && Number(delay) <= 600000) {
      child.R_TEST_SEURAT_DELAY_MS = delay;
    }
    const degDelay = trimmed(env.R_TEST_DEG_DELAY_MS);
    if (/^[1-9][0-9]{0,5}$/.test(degDelay) && Number(degDelay) <= 600000) {
      child.R_TEST_DEG_DELAY_MS = degDelay;
    }
  }
  // Same rule as the proxy: never in production.
  if (env.ALLOW_TRUSTED_RDS_LOAD === 'true' && env.NODE_ENV !== 'production') child.ALLOW_TRUSTED_RDS_LOAD = 'true';
  // Runtime identity for approved workflows (r-backend/lib/workflowTrust.R):
  // an image digest, or a digest of this plain R installation.
  if (/^sha256:[0-9a-f]{64}$/.test(trimmed(env.CAIRN_RUNTIME_IMAGE_DIGEST))) {
    child.CAIRN_RUNTIME_IMAGE_DIGEST = trimmed(env.CAIRN_RUNTIME_IMAGE_DIGEST);
  }
  if (env.CAIRN_RUNTIME_LOCAL_INSTALL === '1') child.CAIRN_RUNTIME_LOCAL_INSTALL = '1';
  return child;
}

function requestRJson(runtime, requestPath, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 1000;
  const maxResponseBytes = Number(options.maxResponseBytes) > 0
    ? Number(options.maxResponseBytes)
    : 256 * 1024;
  const transport = runtime.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    let deadline = null;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      if (error) reject(error);
      else resolve(value);
    };
    try {
      req = transport.request({
        protocol: runtime.protocol,
        hostname: runtime.hostname,
        port: runtime.port,
        method: 'GET',
        path: requestPath,
        headers: {
          ...(options.headers || {}),
          'X-API-Token': runtime.token,
          Accept: 'application/json',
        },
      }, (res) => {
        const chunks = [];
        let bytes = 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > maxResponseBytes) {
            req.destroy();
            finish(Object.assign(new Error('R readiness response exceeded its limit.'), { code: 'R_RESPONSE_TOO_LARGE' }));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          if (res.statusCode < 200 || res.statusCode >= 300) {
            finish(Object.assign(new Error('R readiness check failed.'), { code: 'R_NOT_READY', httpStatus: res.statusCode }));
            return;
          }
          let body;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            finish(Object.assign(new Error('R readiness response was invalid.'), { code: 'R_INVALID_RESPONSE' }));
            return;
          }
          finish(null, body);
        });
        res.on('error', () => finish(Object.assign(new Error('R readiness response was interrupted.'), { code: 'R_UNREACHABLE' })));
      });
    } catch {
      finish(Object.assign(new Error('R runtime is unreachable.'), { code: 'R_UNREACHABLE' }));
      return;
    }
    deadline = setTimeout(() => {
      req.destroy();
      finish(Object.assign(new Error('R readiness check timed out.'), { code: 'R_TIMEOUT' }));
    }, timeoutMs);
    if (typeof deadline.unref === 'function') deadline.unref();
    req.on('error', () => finish(Object.assign(new Error('R runtime is unreachable.'), { code: 'R_UNREACHABLE' })));
    req.end();
  });
}

async function probeRHealth(runtime, options = {}) {
  return requestRJson(runtime, '/health', options);
}

async function probeWorkerRReadiness(runtime, options = {}) {
  const nonce = trimmed(options.storageProbeNonce).toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(nonce)) {
    throw Object.assign(new Error('Worker storage challenge is invalid.'), { code: 'R_STORAGE_PROBE_INVALID' });
  }
  const body = await requestRJson(runtime, '/internal/worker-readiness', {
    ...options,
    headers: { 'X-Storage-Probe-Nonce': nonce },
  });
  if (!body || body.status !== 'ok' || body.storage_shared !== true) {
    throw Object.assign(new Error('R runtime cannot see the worker durable storage root.'), { code: 'R_STORAGE_NOT_SHARED' });
  }
  if (typeof body.runtime_session_id !== 'string'
      || !/^[A-Za-z0-9._-]{8,128}$/.test(body.runtime_session_id)) {
    throw Object.assign(new Error('R runtime instance identity is unavailable.'), {
      code: 'R_RUNTIME_INSTANCE_MISSING',
    });
  }
  const capabilities = body.capabilities && typeof body.capabilities === 'object'
    ? body.capabilities
    : {};
  body.capabilities = {
    pathwayEnrichment: capabilities.pathway_enrichment === true,
    cellChat: capabilities.cellchat === true,
  };
  return body;
}

module.exports = {
  DEFAULT_R_PORT,
  DEFAULT_R_COMPUTE_PORT,
  resolveRComputeConfig,
  MIN_EXTERNAL_TOKEN_LENGTH,
  STORAGE_PROBE_PREFIX,
  STORAGE_PROBE_CONTENT,
  R_CHILD_OS_ENV_ALLOWLIST,
  R_SESSION_LIMIT_ENV_NAMES,
  isLoopbackHost,
  isPrivateIpLiteral,
  parseRBackendUrl,
  resolveRRuntimeConfig,
  buildRChildEnv,
  requestRJson,
  probeRHealth,
  probeWorkerRReadiness,
};
