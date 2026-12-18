// src/api.js
// Replaces the window.electronAPI object with standard fetch calls to our Express server.
import { publicErrorMessage } from './publicError';
import { withExecutionTarget } from './runtime/executionTarget';
import { clearSubmissionRecovery, submitWithRecovery } from './executions/submissionRecovery';
// Register private-R storage cleanup before any logout or account switch,
// including when the console has not been opened in this renderer.
import './executions/privateSubmissionRecovery';
import { noteProjectJobStatus } from './projectJobEvents';

// API base URL is configured via Vite env (VITE_API_BASE_URL).
// When unset, fall back to same-origin relative requests (empty base),
// which is the correct default for a single-origin deployment where the
// Express server also serves the built frontend.
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
const DEG_FIND_MARKERS_JOB_TYPE = 'deg.find_markers.v1';
const ENRICHMENT_GSEA_JOB_TYPE = 'enrichment.gsea.v1';
const CELLCHAT_INFERENCE_JOB_TYPE = 'cellchat.infer.v1';
const SEURAT_PIPELINE_JOB_TYPE = 'seurat.pipeline.v1';
const MULTI_SAMPLE_SEURAT_PIPELINE_JOB_TYPE = 'seurat.multisample.v1';
const SPATIAL_SEURAT_PIPELINE_JOB_TYPE = 'spatial.seurat.v1';
const CHECKPOINT_SAVE_JOB_TYPE = 'checkpoint.save.v1';
const CHECKPOINT_FORK_JOB_TYPE = 'checkpoint.fork.v1';
const DEG_FIND_MARKERS_PARAM_KEYS = new Set([
  'groupBy',
  'assay',
  'onlyPositive',
  'minPct',
  'logfcThreshold',
  'testUse',
  'maxCellsPerIdent',
  'randomSeed',
  'topMarkersPerCluster',
]);
const ENRICHMENT_GSEA_PARAM_KEYS = new Set([
  'groupBy',
  'assay',
  'targetGroup',
  'species',
  'geneSetCollection',
  'minGeneSetSize',
  'maxGeneSetSize',
  'adjustedPValueCutoff',
  'topPathways',
  'maxCellsPerIdent',
  'randomSeed',
]);
const CELLCHAT_INFERENCE_PARAM_KEYS = new Set([
  'groupBy',
  'assay',
  'species',
  'databaseCategory',
  'analysisIntent',
  'minCellsPerGroup',
  'maxCellsPerGroup',
  'maxTotalCells',
  'pValueCutoff',
  'topInteractions',
  'topPathways',
  'randomSeed',
]);
const SEURAT_PIPELINE_PARAM_KEYS = new Set([
  'stopAfter',
  'minCells',
  'minFeatures',
  'applyQcFilter',
  'minFeaturesFilter',
  'maxFeaturesFilter',
  'maxPercentMt',
  'minCountsFilter',
  'normalizationMethod',
  'scaleFactor',
  'variableFeatures',
  'pcaDims',
  'clusterDims',
  'clusterResolution',
  'umapDims',
  'umapComponents',
  'umapNeighbors',
  'umapMinDist',
  'seed',
  'integrationMethod',
  'integrationBatch',
]);

export function apiUrl(path) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export function buildDegFindMarkersJobPayload(objectId, params = {}, { executionTarget } = {}) {
  const safeParams = {};
  const rawParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  for (const [key, value] of Object.entries(rawParams)) {
    if (DEG_FIND_MARKERS_PARAM_KEYS.has(key)) safeParams[key] = value;
  }
  return {
    jobType: DEG_FIND_MARKERS_JOB_TYPE,
    analysisObjectId: objectId,
    parameters: safeParams,
    ...(executionTarget === 'slurm' ? { executionTarget } : {}),
  };
}

export function buildEnrichmentGseaJobPayload(objectId, params = {}, { executionTarget } = {}) {
  const safeParams = {};
  const rawParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  for (const [key, value] of Object.entries(rawParams)) {
    if (ENRICHMENT_GSEA_PARAM_KEYS.has(key)) safeParams[key] = value;
  }
  return {
    jobType: ENRICHMENT_GSEA_JOB_TYPE,
    analysisObjectId: objectId,
    parameters: safeParams,
    ...(executionTarget === 'slurm' ? { executionTarget } : {}),
  };
}

export function buildCellChatInferenceJobPayload(objectId, params = {}, { executionTarget } = {}) {
  const safeParams = {};
  const rawParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  for (const [key, value] of Object.entries(rawParams)) {
    if (CELLCHAT_INFERENCE_PARAM_KEYS.has(key)) safeParams[key] = value;
  }
  return {
    jobType: CELLCHAT_INFERENCE_JOB_TYPE,
    analysisObjectId: objectId,
    parameters: safeParams,
    ...(executionTarget === 'slurm' ? { executionTarget } : {}),
  };
}

export function buildSeuratPipelineJobPayload({ datasetId, analysisObjectId, params = {}, executionTarget } = {}) {
  const safeParams = {};
  const rawParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  for (const [key, value] of Object.entries(rawParams)) {
    if (SEURAT_PIPELINE_PARAM_KEYS.has(key)) safeParams[key] = value;
  }
  return {
    jobType: SEURAT_PIPELINE_JOB_TYPE,
    ...(datasetId ? { datasetId } : {}),
    ...(analysisObjectId ? { analysisObjectId } : {}),
    parameters: safeParams,
    ...(executionTarget === 'slurm' ? { executionTarget } : {}),
  };
}

// sections: two or more Visium bundles analysed together; the first is the job dataset.
export function buildSpatialSeuratPipelineJobPayload({ datasetId, analysisObjectId, params = {}, sections } = {}) {
  const several = Array.isArray(sections) && sections.length > 1;
  const base = buildSeuratPipelineJobPayload({ datasetId: several ? sections[0]?.datasetId : datasetId, analysisObjectId, params });
  return {
    ...base,
    jobType: SPATIAL_SEURAT_PIPELINE_JOB_TYPE,
    parameters: {
      ...base.parameters,
      ...(Number.isInteger(params?.binSizeUm) ? { binSizeUm: params.binSizeUm } : {}),
      ...(several ? { samples: sections.map(section => ({ datasetId: section?.datasetId, sampleName: section?.sampleName })) } : {}),
    },
  };
}

export function buildMultiSampleSeuratPipelineJobPayload({ samples = [], analysisObjectId, params = {}, executionTarget } = {}) {
  const primaryDatasetId = Array.isArray(samples) ? samples[0]?.datasetId : null;
  const base = buildSeuratPipelineJobPayload({
    datasetId: primaryDatasetId,
    analysisObjectId,
    params,
    executionTarget,
  });
  return {
    ...base,
    jobType: MULTI_SAMPLE_SEURAT_PIPELINE_JOB_TYPE,
    parameters: {
      ...base.parameters,
      samples: Array.isArray(samples) ? samples.map(sample => ({
        datasetId: sample?.datasetId,
        sampleName: sample?.sampleName,
        conditionName: sample?.conditionName,
        donorCode: sample?.donorCode || null,
        batch: sample?.batch || null,
      })) : [],
    },
  };
}

export function buildCheckpointForkJobPayload(analysisObjectId) {
  return {
    jobType: CHECKPOINT_FORK_JOB_TYPE,
    analysisObjectId,
    parameters: {},
  };
}

export function buildCheckpointSaveJobPayload(analysisObjectId) {
  return {
    jobType: CHECKPOINT_SAVE_JOB_TYPE,
    analysisObjectId,
    parameters: {},
  };
}

const CLIENT_ID = localStorage.getItem('client_id') || Math.random().toString(36).slice(2, 11);
localStorage.setItem('client_id', CLIENT_ID);
// The HttpOnly session cookie set by the backend is the only authentication
// credential. This key remains exported solely so migration cleanup and tests
// can remove bearer credentials left by pre-cookie releases.
const AUTH_TOKEN_KEY = 'cairn_auth_token';
const AUTH_USER_KEY = 'cairn_auth_user';
const AUTH_SESSION_KEY_PREFIXES = ['cairn_auth_', 'cairn_session'];
const SESSION_STORAGE_KEYS = ['client_id'];

// Purge bearer credentials left by pre-cookie-only releases. The key remains
// exported for migration tests but is never used for authentication.
localStorage.removeItem(AUTH_TOKEN_KEY);

function getCurrentUser() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_USER_KEY) || 'null');
  } catch {
    return null;
  }
}

function persistAuthResponse(data) {
  if (!data?.user) return data;
  localStorage.setItem(AUTH_USER_KEY, JSON.stringify(data.user));
  return data.user;
}

export async function clearAuthSessionStorage() {
  await clearSubmissionRecovery();
  const keysToRemove = new Set([AUTH_TOKEN_KEY, AUTH_USER_KEY, ...SESSION_STORAGE_KEYS]);
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key && AUTH_SESSION_KEY_PREFIXES.some(prefix => key.startsWith(prefix))) {
      keysToRemove.add(key);
    }
  }
  keysToRemove.forEach(key => localStorage.removeItem(key));
}

function pickFiles({ accept = '', directory = false, multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple || directory;
    if (directory) {
      input.webkitdirectory = true;
      input.directory = true;
    }
    input.style.display = 'none';
    input.addEventListener('change', () => {
      resolve(Array.from(input.files || []));
      input.remove();
    }, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

async function uploadSingleFile(file) {
  return withExecutionTarget(async () => {
  const form = new FormData();
  form.append('file', file, file.name);
  const headers = {};

  const res = await fetch(apiUrl('/api/upload'), { method: 'POST', headers, body: form, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data.path;
  }, { mutation: true });
}

async function uploadDirectory(files) {
  return withExecutionTarget(async () => {
  const form = new FormData();
  files.forEach((file) => {
    form.append('files', file, file.name);
    form.append('relativePaths', file.webkitRelativePath || file.name);
  });
  const headers = {};

  const res = await fetch(apiUrl('/api/upload-directory'), { method: 'POST', headers, body: form, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data.path;
  }, { mutation: true });
}

async function pickAndUploadFile(kind = '') {
  const accepts = {
    csv: '.csv,.tsv,.txt',
    rds: '.rds',
    h5: '.h5,.h5ad,.h5seurat'
  };
  const files = await pickFiles({ accept: accepts[kind] || '', multiple: false });
  if (!files[0]) return null;
  return uploadSingleFile(files[0]);
}

async function pickAndUploadDirectory() {
  const files = await pickFiles({ directory: true });
  if (files.length === 0) return null;
  return uploadDirectory(files);
}

function formatRequestError(error) {
  return publicErrorMessage(error);
}

async function performRequest(endpoint, options = {}) {
  options.headers = options.headers || {};
  options.headers['Content-Type'] = options.headers['Content-Type'] || 'application/json';
  options.headers['X-Client-ID'] = CLIENT_ID;
  // Send the HttpOnly session cookie (source of auth truth) even cross-origin.
  options.credentials = options.credentials || 'include';

  const res = await fetch(apiUrl(endpoint), options);
  if (!res.ok) {
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    const error = new Error(
      body && typeof body.error === 'string' ? body.error : (text || res.statusText)
    );
    error.status = res.status;
    if (body && typeof body.code === 'string') error.code = body.code;
    if (body && body.canCopyToServer === true) error.canCopyToServer = true;
    if (body && body.copyToComputer && typeof body.copyToComputer === 'object') {
      error.copyToComputer = { name: typeof body.copyToComputer.name === 'string' ? body.copyToComputer.name : null };
    }
    throw error;
  }
  if (res.status === 204) return null;
  return res.json();
}

async function req(endpoint, options = {}) {
  const projectSubmission = options.method === 'POST' && /^\/api\/projects\/([^/]+)\/jobs$/.exec(endpoint);
  if (projectSubmission) {
    const body = JSON.parse(options.body || '{}');
    return submitWithRecovery({ projectId: decodeURIComponent(projectSubmission[1]), requestId: body.requestId,
      submit: requestId => performRequest(endpoint, { ...options, body: JSON.stringify({ ...body, requestId }) }) });
  }
  return withExecutionTarget(() => performRequest(endpoint, options), { mutation: Boolean(options.method && options.method !== 'GET') });
}

async function requestRuntimeReadiness(projectId, { signal } = {}) {
  const controller = new AbortController();
  let reader;
  const abort = () => controller.abort();
  if (signal?.aborted) throw new DOMException('The readiness check was canceled.', 'AbortError');
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 8000);
  try {
    const query = projectId ? `?${new URLSearchParams({ projectId })}` : '';
    const response = await fetch(apiUrl(`/api/runtime/readiness${query}`), {
      credentials: 'include', signal: controller.signal,
      headers: { Accept: 'application/json', 'X-Client-ID': CLIENT_ID },
    });
    if (!response.ok) throw Object.assign(new Error('The server did not confirm readiness.'), { status: response.status });
    const maxBytes = 32768;
    if (Number(response.headers?.get('content-length')) > maxBytes) throw new Error('Readiness response exceeds its limit.');
    if (response.body?.getReader) {
      reader = response.body.getReader();
      const chunks = []; let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error('Readiness response exceeds its limit.');
        chunks.push(value);
      }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return JSON.parse(new TextDecoder().decode(bytes));
    }
    const value = await response.json();
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > maxBytes) throw new Error('Readiness response exceeds its limit.');
    return value;
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) throw Object.assign(new Error('The server readiness check timed out.'), { code: 'READINESS_TIMEOUT' });
    throw error;
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort);
    controller.abort(); if (reader) void reader.cancel().catch(() => {});
  }
}

async function downloadResponse(endpoint, fallbackFilename) {
  const res = await fetch(apiUrl(endpoint), {
    credentials: 'include',
    headers: { 'X-Client-ID': CLIENT_ID },
  });
  if (!res.ok) {
    const text = await res.text();
    const error = new Error(text || res.statusText);
    error.status = res.status;
    throw error;
  }
  const disposition = res.headers.get('content-disposition') || '';
  const filename = disposition.match(/filename="([^"\r\n]+)"/i)?.[1] || fallbackFilename;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return { filename, sizeBytes: blob.size };
}

function formatRVersion(version) {
  if (!version) return 'Unknown';
  const text = String(version).trim();
  if (!text) return 'Unknown';
  return /^R\b/i.test(text) ? text : `R ${text}`;
}

async function checkRuntimeDiagnostics() {
  const data = await req('/api/runtime/diagnostics');
  return {
    version: formatRVersion(data.runtime?.rVersion || data.runtime?.version || data.rVersion),
    supportedTarget: data.supportedTarget || 'R 4.5.x',
    runtimeStatus: data.runtime?.status || 'unknown',
  };
}

async function getComputeRuntimeStatus() {
  const data = await req('/api/runtime/compute-status');
  const status = ['ready', 'unavailable', 'unknown'].includes(data?.status) ? data.status : 'unknown';
  return {
    status,
    updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : null,
    // 'runner': the person's analyses run on their own connected computer.
    where: data?.where === 'runner' ? 'runner' : 'server',
    runnerId: typeof data?.runnerId === 'string' ? data.runnerId : null,
    runnerName: typeof data?.runnerName === 'string' ? data.runnerName : null,
    // A run waiting for an offline computer may move to the server.
    serverCanRun: data?.serverCanRun === true,
    capabilities: data?.capabilities && typeof data.capabilities === 'object'
      ? {
        pathwayEnrichment: typeof data.capabilities.pathwayEnrichment === 'boolean'
          ? data.capabilities.pathwayEnrichment : undefined,
        cellChat: typeof data.capabilities.cellChat === 'boolean'
          ? data.capabilities.cellChat : undefined,
      }
      : {},
  };
}

// Report a job read from the backend so a running job that finishes can
// refresh the project's saved versions (see projectJobEvents.js).
function noteJob(projectId, job) {
  noteProjectJobStatus(projectId, job);
  return job;
}

async function postProjectJob(projectId, options) {
  return noteJob(projectId, await req(`/api/projects/${projectId}/jobs`, options));
}

// The app registers how to wait for the open analysis to be reloaded into R
// after R lost it (a restart). Resolves true once it is back.
let liveReloadWaiter = null;
export function setLiveReloadWaiter(waiter) {
  liveReloadWaiter = typeof waiter === 'function' ? waiter : null;
}

// The server runs one R request per person at a time and refuses others with
// 429 "R service is busy" before they reach R, so they are safe to send again.
// Wait for the earlier one (often an autosave) instead of failing the click.
const R_BUSY_WAIT_MS = 2 * 60 * 1000;
export async function fetchWhileRBusy(url, options, { waitMs = R_BUSY_WAIT_MS, sleep } = {}) {
  const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = Date.now() + waitMs;
  for (;;) {
    const res = await fetch(url, options);
    if (res.status !== 429 || Date.now() >= deadline || options?.signal?.aborted) return res;
    let body = null;
    try { body = await res.clone().json(); } catch { /* not JSON */ }
    if (!/\bbusy\b/i.test(String(body?.error || ''))) return res;
    const retryAfter = Number(res.headers.get('retry-after'));
    await pause(Math.min(5000, Math.max(500, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000)));
    if (options?.signal?.aborted) return res;
  }
}

async function rRequest(endpoint, options) {
    try {
      return await withExecutionTarget(async () => {
      options.headers = options.headers || {};
      options.headers['X-Client-ID'] = CLIENT_ID;
      options.headers['X-Cairn-CSRF'] = '1';
      options.credentials = options.credentials || 'include';

      const res = await fetchWhileRBusy(apiUrl(`/api/r${endpoint}`), options);
      const contentType = res.headers.get('content-type');
      let data;
      if (contentType && contentType.includes('application/json')) {
        data = await res.json();
      } else {
        data = await res.text();
      }
      
      if (!res.ok) {
        if (typeof data === 'object' && data.error) return { ...data, error: publicErrorMessage({ message: data.error, code: data.code }) };
        return { error: publicErrorMessage(typeof data === 'string' ? data : res.statusText) };
      }
      
      return data;
      }, { mutation: Boolean(options.method && options.method !== 'GET') });
    } catch (e) {
      return { error: publicErrorMessage(e), ...(e.code ? { code: e.code } : {}) };
    }
}

export const electronAPI = {
  // R Plumber Proxy. When R no longer holds the open analysis it refuses
  // before doing anything, so the request is sent once more after the saved
  // version is reloaded and the page never sees the failure.
  apiRequest: async (endpoint, options = {}) => {
    const data = await rRequest(endpoint, options);
    if (data?.code === 'LIVE_OBJECT_MISSING' && liveReloadWaiter && await liveReloadWaiter()) {
      return rRequest(endpoint, options);
    }
    return data;
  },

  // Auth / DB calls
  registrationPolicy: async () => {
    try {
      return await req('/api/auth/policy', { method: 'GET' });
    } catch {
      // Fail closed in the UI. Login remains available even if the policy probe
      // is temporarily unavailable.
      return { registrationEnabled: false };
    }
  },
  signup: async (email, password, displayName) => {
    try {
      const data = await req('/api/auth/signup', { method: 'POST', body: JSON.stringify({ email, password, displayName }) });
      return persistAuthResponse(data);
    } catch (error) {
      return { error: formatRequestError(error) };
    }
  },
  login: async (email, password) => {
    try {
      const data = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      return persistAuthResponse(data);
    } catch (error) {
      return { error: formatRequestError(error) };
    }
  },
  changePassword: async (currentPassword, newPassword) => {
    try {
      const data = await req('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      return persistAuthResponse(data);
    } catch (error) {
      return { error: formatRequestError(error), status: error.status };
    }
  },
  getCurrentUser,
  // Restore auth state from the HttpOnly session cookie (source of truth). The
  // cookie is not readable by JS, so the app asks the backend who it is.
  restoreSession: async () => {
    // Purge credentials that an older release may have written after this
    // module was loaded. They are never sent or accepted as authentication.
    localStorage.removeItem(AUTH_TOKEN_KEY);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    try {
      const headers = { 'X-Client-ID': CLIENT_ID };
      const res = await fetch(apiUrl('/api/auth/session'), {
        method: 'GET',
        headers,
        credentials: 'include',
        signal: controller.signal,
      });
      if (!res.ok) {
        if (res.status === 401) {
          await clearAuthSessionStorage();
          return null;
        }
        const error = new Error('The session could not be checked. Please retry.');
        error.status = res.status;
        throw error;
      }
      const data = await res.json();
      if (data?.user?.email) {
        localStorage.setItem(AUTH_USER_KEY, JSON.stringify(data.user));
        return data.user;
      }
      throw new Error('The session response was incomplete. Please retry.');
    } finally {
      // Network/backend failures propagate to the retry screen. Cached user
      // metadata remains display-only and never authenticates the workspace.
      clearTimeout(timeoutId);
    }
  },
  startDemoGuest: async () => {
    try {
      const data = await req('/api/auth/demo-guest', { method: 'POST' });
      return persistAuthResponse(data);
    } catch (error) {
      return { error: formatRequestError(error) };
    }
  },
  logout: async () => {
    // Keep local state until the server confirms that every session issued for
    // this user has been revoked. A failed request is visible and retryable.
    try {
      const res = await fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        headers: { 'X-Client-ID': CLIENT_ID },
        credentials: 'include'
      });
      if (!res || !res.ok) {
        const data = await res?.json?.().catch(() => ({}));
        return { error: data?.error || 'Session revocation failed. Please retry.' };
      }
      const data = await res.json().catch(() => ({}));
      if (data?.allSessionsRevoked !== true) {
        // The server clears an invalid/expired cookie on this successful path.
        // There is no authenticated session left to preserve, so make the login
        // screen reachable while accurately warning about the revoke-all result.
        await clearAuthSessionStorage();
        return {
          success: true,
          allSessionsRevoked: false,
          warning: 'The current session had already expired; other sessions could not be revoked.',
        };
      }
      await clearAuthSessionStorage();
      return { success: true };
    } catch {
      return { error: 'Session revocation failed. Please check your connection and retry.' };
    }
  },
  
  // Figures
  getFigures: async () => req('/api/db/figures'),
  saveFigure: async (record) => req('/api/db/figures', { method: 'POST', body: JSON.stringify(record) }),
  deleteFigure: async (id) => req(`/api/db/figures/${id}`, { method: 'DELETE' }),

  // Provenance
  saveProvenance: async (envelope) => req('/api/db/provenance', { method: 'POST', body: JSON.stringify(envelope) }),
  getProvenance: async (id) => req(`/api/db/provenance/${id}`),
  getAllProvenance: async () => req('/api/db/provenance'),
  getProvenanceChain: async (id) => req(`/api/db/provenance-chain/${id}`),
  deleteProvenance: async (id) => req(`/api/db/provenance/${id}`, { method: 'DELETE' }),

  // Analysis Objects (durable, ownership-scoped object identity)
  createAnalysisObject: async (payload) => req('/api/analysis-objects', { method: 'POST', body: JSON.stringify(payload || {}) }),
  listAnalysisObjects: async (filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/analysis-objects${qs ? `?${qs}` : ''}`);
  },
  getAnalysisObject: async (id) => req(`/api/analysis-objects/${id}`),

  // Jobs (durable, ownership-scoped long-running task records)
  createJob: async (payload) => req('/api/jobs', { method: 'POST', body: JSON.stringify(payload || {}) }),
  listJobs: async (filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/jobs${qs ? `?${qs}` : ''}`);
  },
  getJob: async (id) => req(`/api/jobs/${id}`),
  getJobLogs: async (id) => req(`/api/jobs/${id}/logs`),
  cancelJob: async (id) => req(`/api/jobs/${id}/cancel`, { method: 'POST' }),

  // Organizations & Projects (membership + authorization foundation)
  createOrganization: async (payload) => req('/api/organizations', { method: 'POST', body: JSON.stringify(payload || {}) }),
  listOrganizations: async () => req('/api/organizations'),
  getOrganization: async (id) => req(`/api/organizations/${id}`),
  createProject: async (payload) => req('/api/projects', { method: 'POST', body: JSON.stringify(payload || {}) }),
  listProjects: async () => req('/api/projects'),
  getProject: async (id) => req(`/api/projects/${id}`),
  updateProject: async (id, payload) => req(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(payload || {}) }),
  // Datasets (project-scoped). Thin wrappers; ids/owner/storage are server-controlled.
  createDataset: async (projectId, payload) => req(`/api/projects/${projectId}/datasets`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listDatasets: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/projects/${projectId}/datasets${qs ? `?${qs}` : ''}`);
  },
  getDataset: async (projectId, datasetId) => req(`/api/projects/${projectId}/datasets/${datasetId}`),
  updateDataset: async (projectId, datasetId, payload) => req(`/api/projects/${projectId}/datasets/${datasetId}`, { method: 'PATCH', body: JSON.stringify(payload || {}) }),
  removeDataset: async (projectId, datasetId) => req(`/api/projects/${projectId}/datasets/${datasetId}`, { method: 'DELETE' }),
  listProjectPipelineDefinitions: async (projectId) => req(`/api/projects/${projectId}/pipeline-definitions`),
  getPipelineRegistryCapabilities: async () => req('/api/pipeline-registry/capabilities'),
  getExpertRCapabilities: async (projectId) => req(`/api/expert-r/capabilities${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  listPrivateRKernels: async (projectId, { workspaceId, limit } = {}) => {
    const query = new URLSearchParams();
    if (workspaceId) query.set('workspaceId', workspaceId);
    if (limit) query.set('limit', String(limit));
    return req(`/api/private-r-kernels/${encodeURIComponent(projectId)}${query.size ? `?${query}` : ''}`);
  },
  startPrivateRKernel: async (projectId, input) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}`, {
    method: 'POST', body: JSON.stringify(input),
  }),
  getPrivateRKernel: async (projectId, kernelId) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}`),
  executePrivateRKernel: async (projectId, kernelId, input) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/executions`, {
    method: 'POST', body: JSON.stringify(input),
  }),
  listPrivateRExecutions: async (projectId, kernelId, { limit, before } = {}) => {
    const query = new URLSearchParams();
    if (limit) query.set('limit', String(limit));
    if (before) query.set('before', String(before));
    return req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/executions${query.size ? `?${query}` : ''}`);
  },
  getPrivateRExecution: async (projectId, kernelId, executionId) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/executions/${encodeURIComponent(executionId)}`),
  stopPrivateRKernel: async (projectId, kernelId) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/stop`, { method: 'POST' }),
  interruptPrivateRKernel: async (projectId, kernelId, input) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/interrupt`, { method: 'POST', body: JSON.stringify(input) }),
  restartPrivateRKernel: async (projectId, kernelId, input) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/restart`, { method: 'POST', body: JSON.stringify(input) }),
  getPrivateRRestart: async (projectId, kernelId) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/restart`),
  publishPrivateROutput: async (projectId, kernelId, input) => req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/publications`, { method: 'POST', body: JSON.stringify(input) }),
  listPrivateRPublications: async (projectId, kernelId, { limit, before } = {}) => {
    const qs = new URLSearchParams(Object.entries({ limit, before }).filter(([, value]) => value != null)).toString();
    return req(`/api/private-r-kernels/${encodeURIComponent(projectId)}/${encodeURIComponent(kernelId)}/publications${qs ? `?${qs}` : ''}`);
  },
  getExpertREnvironment: async (projectId) => req(`/api/expert-r/environment?projectId=${encodeURIComponent(projectId)}`),
  listExpertRInputs: async (projectId) => req(`/api/expert-r/projects/${projectId}/inputs`),
  uploadExpertRInput: async (projectId, file) => {
    return withExecutionTarget(async () => {
    const form = new FormData();
    form.append('file', file, file.name);
    const res = await fetch(apiUrl(`/api/expert-r/projects/${projectId}/inputs`), {
      method: 'POST', body: form, credentials: 'include',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
    }, { mutation: true });
  },
  publishPipelineRegistryDefinition: async (manifest) =>
    req('/api/pipeline-registry/definitions', { method: 'POST', body: JSON.stringify({ manifest }) }),
  getProjectPipelineSelection: async (projectId) => req(`/api/projects/${projectId}/pipeline-selection`),
  setProjectPipelineSelection: async (projectId, pipelineId) =>
    req(`/api/projects/${projectId}/pipeline-selection`, { method: 'PUT', body: JSON.stringify({ pipelineId }) }),
  // Multipart dataset upload: the server chooses the storage location and records
  // sha256/size. `metadata` (if given) is sent as a JSON string form field.
  uploadDataset: async (projectId, file, metadata = {}, fileType) => {
    return withExecutionTarget(async () => {
    const form = new FormData();
    form.append('file', file, file.name);
    if (fileType) form.append('fileType', fileType);
    if (metadata && Object.keys(metadata).length > 0) form.append('metadata', JSON.stringify(metadata));
    const headers = {};
    const res = await fetch(apiUrl(`/api/projects/${projectId}/datasets`), { method: 'POST', headers, body: form, credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
    }, { mutation: true });
  },

  // Copies one granted server-folder file (chosen in ServerDataFilePicker) into
  // the project as a pipeline input dataset.
  addDatasetFromServerFolder: async (projectId, source, metadata = {}, fileType) =>
    req(`/api/projects/${projectId}/datasets/from-server-folder`, { method: 'POST', body: JSON.stringify({ source, fileType, metadata }) }),

  // Input files in folders shared from the person's connected computer; an
  // added file stays on that computer.
  listComputerFiles: async (projectId, extensions = []) =>
    req(`/api/projects/${projectId}/computer-files${extensions.length ? `?extensions=${encodeURIComponent(extensions.join(','))}` : ''}`),
  addDatasetFromComputer: async (projectId, source, metadata = {}, fileType) =>
    req(`/api/projects/${projectId}/datasets/from-computer`, { method: 'POST', body: JSON.stringify({ ...source, fileType, metadata }) }),
  checkComputerDatasetAgain: async (projectId, datasetId) =>
    req(`/api/projects/${projectId}/datasets/${datasetId}/check-again`, { method: 'POST', body: '{}' }),

  // Project-scoped analysis objects & jobs (project metadata/history; ids/owner/
  // project/status are server-controlled). R execution/state is unchanged here —
  // these are metadata APIs only.
  createProjectAnalysisObject: async (projectId, payload) =>
    req(`/api/projects/${projectId}/analysis-objects`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listProjectAnalysisObjects: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/projects/${projectId}/analysis-objects${qs ? `?${qs}` : ''}`);
  },
  getProjectAnalysisObject: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}`),
  // Persist a small, safe display summary (cells/features/density) so the Workspace
  // card keeps accurate counts after a refresh. Metadata-only; server rejects any
  // storage/state/owner/project field. R execution/state is unchanged.
  renameProjectAnalysisObject: async (projectId, objectId, displayName) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/name`, { method: 'PATCH', body: JSON.stringify({ displayName }) }),
  discardEmptyProjectAnalysisObject: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/empty`, { method: 'DELETE' }),
  setProjectAnalysisObjectHidden: async (projectId, objectId, hidden) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/hidden`, { method: 'POST', body: JSON.stringify({ hidden: hidden === true }) }),
  updateProjectAnalysisObjectSummary: async (projectId, objectId, summary) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/summary`, { method: 'PATCH', body: JSON.stringify(summary || {}) }),
  // Read-only analysis-object lineage (DAG). The edge table is the graph source;
  // these return public-safe edge/graph metadata only (no create/mutate wrapper —
  // edges are created server-side by the checkpoint helper / future multi-parent ops).
  getProjectAnalysisObjectParents: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/parents`),
  getProjectAnalysisObjectChildren: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/children`),
  getProjectAnalysisObjectLineage: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/lineage`),
  // Explicit study design. Contrast validation is server-derived from the
  // samples bound to the selected immutable analysis object.
  createStudyCondition: async (projectId, payload) =>
    req(`/api/projects/${projectId}/conditions`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listStudyConditions: async (projectId) => req(`/api/projects/${projectId}/conditions`),
  createBiologicalSample: async (projectId, payload) =>
    req(`/api/projects/${projectId}/samples`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listBiologicalSamples: async (projectId) => req(`/api/projects/${projectId}/samples`),
  deleteStudyCondition: async (projectId, conditionId) =>
    req(`/api/projects/${projectId}/conditions/${encodeURIComponent(conditionId)}`, { method: 'DELETE' }),
  deleteBiologicalSample: async (projectId, sampleId) =>
    req(`/api/projects/${projectId}/samples/${encodeURIComponent(sampleId)}`, { method: 'DELETE' }),
  bindSampleToAnalysisObject: async (projectId, objectId, payload) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/sample-bindings`, {
      method: 'POST', body: JSON.stringify(payload || {}),
    }),
  listAnalysisObjectSampleBindings: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/sample-bindings`),
  createConditionContrast: async (projectId, payload) =>
    req(`/api/projects/${projectId}/contrasts`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  moveConditionContrast: async (projectId, contrastId, analysisObjectId) =>
    req(`/api/projects/${projectId}/contrasts/${contrastId}/move`, { method: 'POST', body: JSON.stringify({ analysisObjectId }) }),
  listConditionContrasts: async (projectId) => req(`/api/projects/${projectId}/contrasts`),
  // Git-like analysis refs. Checkpoint/result objects remain immutable; these
  // APIs move only optimistic branch pointers and review/canonical metadata.
  createAnalysisBranch: async (projectId, payload) =>
    req(`/api/projects/${projectId}/branches`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listAnalysisBranches: async (projectId) => req(`/api/projects/${projectId}/branches`),
  advanceAnalysisBranch: async (projectId, branchId, headAnalysisObjectId, expectedVersion) =>
    req(`/api/projects/${projectId}/branches/${branchId}/head`, {
      method: 'PATCH', body: JSON.stringify({ headAnalysisObjectId, expectedVersion }),
    }),
  publishAnalysisBranch: async (projectId, branchId) =>
    req(`/api/projects/${projectId}/branches/${branchId}/publish`, { method: 'POST', body: '{}' }),
  listAnalysisBranchEvents: async (projectId, branchId) =>
    req(`/api/projects/${projectId}/branches/${branchId}/events`),
  requestAnalysisBranchReview: async (projectId, branchId, payload) =>
    req(`/api/projects/${projectId}/branches/${branchId}/reviews`, {
      method: 'POST', body: JSON.stringify(payload || {}),
    }),
  listAnalysisBranchReviews: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value != null && value !== '')
    ).toString();
    return req(`/api/projects/${projectId}/reviews${qs ? `?${qs}` : ''}`);
  },
  listAnalysisBranchReviewComments: async (projectId, reviewId) =>
    req(`/api/projects/${projectId}/reviews/${reviewId}/comments`),
  addAnalysisBranchReviewComment: async (projectId, reviewId, body) =>
    req(`/api/projects/${projectId}/reviews/${reviewId}/comments`, {
      method: 'POST', body: JSON.stringify({ body }),
    }),
  decideAnalysisBranchReview: async (projectId, reviewId, status, note = '') =>
    req(`/api/projects/${projectId}/reviews/${reviewId}/decision`, {
      method: 'PATCH', body: JSON.stringify({ status, note }),
    }),
  promoteAnalysisBranch: async (projectId, branchId, reviewId) =>
    req(`/api/projects/${projectId}/branches/${branchId}/promote`, {
      method: 'POST', body: JSON.stringify({ reviewId }),
    }),
  getCanonicalAnalysis: async (projectId) => req(`/api/projects/${projectId}/canonical-analysis`),
  compareAnalysisBranches: async (projectId, leftBranchId, rightBranchId) => {
    const qs = new URLSearchParams({ leftBranchId, rightBranchId }).toString();
    return req(`/api/projects/${projectId}/branch-comparison?${qs}`);
  },
  getAnalysisObjectPlacement: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/placement`),
  copyAnalysisObjectToServer: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/placement/copy-to-server`, { method: 'POST', body: '{}' }),
  copyAnalysisObjectToComputer: async (projectId, objectId) =>
    req(`/api/projects/${projectId}/analysis-objects/${objectId}/placement/copy-to-computer`, { method: 'POST', body: '{}' }),
  createProjectJob: async (projectId, payload) =>
    postProjectJob(projectId, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listProjectJobs: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    const jobs = await req(`/api/projects/${projectId}/jobs${qs ? `?${qs}` : ''}`);
    if (Array.isArray(jobs)) jobs.forEach(job => noteProjectJobStatus(projectId, job));
    return jobs;
  },
  getProjectJob: async (projectId, jobId) => noteJob(projectId, await req(`/api/projects/${projectId}/jobs/${jobId}`)),
  getProjectJobLogs: async (projectId, jobId) => req(`/api/projects/${projectId}/jobs/${jobId}/logs`),
  retryProjectJob: async (projectId, jobId) =>
    noteJob(projectId, await req(`/api/projects/${projectId}/jobs/${jobId}/retry`, { method: 'POST', body: '{}' })),
  cancelProjectJob: async (projectId, jobId) =>
    req(`/api/projects/${projectId}/jobs/${jobId}/cancel`, { method: 'POST' }),
  runProjectJobOnServer: async (projectId, jobId) =>
    noteJob(projectId, await req(`/api/projects/${projectId}/jobs/${jobId}/run-on-server`, { method: 'POST', body: '{}' })),
  createDegFindMarkersJob: async (projectId, objectId, params = {}, options = {}) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildDegFindMarkersJobPayload(objectId, params, options)),
    }),
  createEnrichmentGseaJob: async (projectId, objectId, params = {}, options = {}) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildEnrichmentGseaJobPayload(objectId, params, options)),
    }),
  createCellChatInferenceJob: async (projectId, objectId, params = {}, options = {}) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildCellChatInferenceJobPayload(objectId, params, options)),
    }),
  createExploratoryAnalysisJob: async (projectId, objectId, params = {}) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify({
        jobType: 'explore.summarize.v1',
        analysisObjectId: objectId,
        parameters: params,
      }),
    }),
  createCheckpointLoadJob: async (projectId, objectId) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify({
        jobType: 'checkpoint.load.v1',
        analysisObjectId: objectId,
        parameters: {},
      }),
    }),
  createCheckpointSaveJob: async (projectId, objectId) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildCheckpointSaveJobPayload(objectId)),
    }),
  createSeuratPipelineJob: async (projectId, { datasetId, analysisObjectId, params = {}, executionTarget } = {}) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildSeuratPipelineJobPayload({ datasetId, analysisObjectId, params, executionTarget })),
    }),
  createMultiSampleSeuratPipelineJob: async (projectId, { samples = [], analysisObjectId, params = {}, executionTarget } = {}) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildMultiSampleSeuratPipelineJobPayload({ samples, analysisObjectId, params, executionTarget })),
    }),
  createSpatialSeuratPipelineJob: async (projectId, { datasetId, analysisObjectId, params = {}, sections } = {}) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildSpatialSeuratPipelineJobPayload({ datasetId, analysisObjectId, params, sections })),
    }),
  createCheckpointForkJob: async (projectId, analysisObjectId) =>
    postProjectJob(projectId, {
      method: 'POST',
      body: JSON.stringify(buildCheckpointForkJobPayload(analysisObjectId)),
    }),

  // Project-scoped provenance & figure metadata (project metadata/history; ids/
  // owner/project/actor are server-controlled). Append-only; figures never carry
  // a client-supplied or returned file path. R execution/state is unchanged.
  createProjectProvenance: async (projectId, payload) =>
    req(`/api/projects/${projectId}/provenance`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listProjectProvenance: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/projects/${projectId}/provenance${qs ? `?${qs}` : ''}`);
  },
  getProjectProvenance: async (projectId, provenanceId) =>
    req(`/api/projects/${projectId}/provenance/${provenanceId}`),
  createProjectFigure: async (projectId, payload) =>
    req(`/api/projects/${projectId}/figures`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  listProjectFigures: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/projects/${projectId}/figures${qs ? `?${qs}` : ''}`);
  },
  getProjectFigure: async (projectId, figureId) =>
    req(`/api/projects/${projectId}/figures/${figureId}`),
  updateProjectFigure: async (projectId, figureId, changes) =>
    req(`/api/projects/${projectId}/figures/${figureId}`, { method: 'PATCH', body: JSON.stringify(changes || {}) }),
  removeProjectFigure: async (projectId, figureId) =>
    req(`/api/projects/${projectId}/figures/${figureId}`, { method: 'DELETE' }),
  // Selection export: only the objects, jobs and recorded steps the selected
  // figures depend on, in dependency order, with one R script.
  exportFigureBundle: async (projectId, selection) =>
    req(`/api/projects/${projectId}/figures/bundles`, { method: 'POST', body: JSON.stringify(selection || {}) }),

  // Project-scoped job artifact & checkpoint metadata (READ-ONLY). Metadata only —
  // there is no create/mutate wrapper (artifacts are worker/helper-driven) and no
  // download: responses never include a storage path/uri. R execution is unchanged.
  listProjectArtifacts: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/projects/${projectId}/artifacts${qs ? `?${qs}` : ''}`);
  },
  getProjectArtifact: async (projectId, artifactId) =>
    req(`/api/projects/${projectId}/artifacts/${artifactId}`),
  listProjectJobArtifacts: async (projectId, jobId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v != null && v !== '')
    ).toString();
    return req(`/api/projects/${projectId}/jobs/${jobId}/artifacts${qs ? `?${qs}` : ''}`);
  },
  downloadProjectArtifact: async (projectId, artifactId) => downloadResponse(
    `/api/projects/${projectId}/artifacts/${artifactId}/download`,
    `artifact-${artifactId}`
  ),
  downloadReproducibilityManifest: async (projectId, { branchId, analysisObjectId } = {}) => {
    const qs = new URLSearchParams();
    if (branchId) qs.set('branchId', branchId);
    else if (analysisObjectId) qs.set('analysisObjectId', analysisObjectId);
    return downloadResponse(
      `/api/projects/${projectId}/reproducibility-manifest?${qs.toString()}`,
      'reproducibility-manifest.json'
    );
  },
  downloadMethodsText: async (projectId, { branchId, analysisObjectId } = {}) => {
    const qs = new URLSearchParams();
    if (branchId) qs.set('branchId', branchId);
    else if (analysisObjectId) qs.set('analysisObjectId', analysisObjectId);
    return downloadResponse(
      `/api/projects/${projectId}/methods-text?${qs.toString()}`,
      'methods.md'
    );
  },
  listProjectAuditEvents: async (projectId, filters = {}) => {
    const qs = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value != null && value !== '')
    ).toString();
    return req(`/api/projects/${projectId}/audit-events${qs ? `?${qs}` : ''}`);
  },

  listProjectMembers: async (id) => req(`/api/projects/${id}/members`),
  addProjectMember: async (id, email, role) => req(`/api/projects/${id}/members`, { method: 'POST', body: JSON.stringify({ email, role }) }),
  updateProjectMemberRole: async (id, userId, role) => req(`/api/projects/${id}/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
  removeProjectMember: async (id, userId) => req(`/api/projects/${id}/members/${userId}`, { method: 'DELETE' }),

  // Delegated agents (human governance; agents use /api/automation/v1 instead)
  listAgentDelegations: async (id) => req(`/api/projects/${encodeURIComponent(id)}/agent-delegations`),
  createAgentDelegation: async (id, body) => req(`/api/projects/${encodeURIComponent(id)}/agent-delegations`, { method: 'POST', body: JSON.stringify(body) }),
  revokeAgentDelegation: async (id, delegationId, reason) => req(`/api/projects/${encodeURIComponent(id)}/agent-delegations/${encodeURIComponent(delegationId)}/revoke`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }),
  revokeAllAgentDelegations: async (id, scope) => req(`/api/projects/${encodeURIComponent(id)}/agent-delegations/revoke-all`, { method: 'POST', body: JSON.stringify({ scope }) }),
  issueAgentCredential: async (id, delegationId) => req(`/api/projects/${encodeURIComponent(id)}/agent-delegations/${encodeURIComponent(delegationId)}/credentials`, { method: 'POST', body: '{}' }),
  revokeAgentCredential: async (id, delegationId, credentialId) => req(`/api/projects/${encodeURIComponent(id)}/agent-delegations/${encodeURIComponent(delegationId)}/credentials/${encodeURIComponent(credentialId)}/revoke`, { method: 'POST', body: '{}' }),
  listAgentProposals: async (id) => req(`/api/projects/${encodeURIComponent(id)}/agent-proposals`),
  getAgentProposal: async (id, proposalId) => req(`/api/projects/${encodeURIComponent(id)}/agent-proposals/${encodeURIComponent(proposalId)}`),
  reviewAgentProposal: async (id, proposalId, decision, note) => req(`/api/projects/${encodeURIComponent(id)}/agent-proposals/${encodeURIComponent(proposalId)}/review`, { method: 'POST', body: JSON.stringify(note ? { decision, note } : { decision }) }),
  listAutomationAudit: async (id) => req(`/api/projects/${encodeURIComponent(id)}/automation-audit?limit=50`),
  listComputeTargets: async (id) => req(`/api/projects/${encodeURIComponent(id)}/compute-targets`),
  listWorkflowReleases: async (id) => req(`/api/projects/${encodeURIComponent(id)}/workflow-releases`),
  getWorkflowRuntime: async (id) => req(`/api/projects/${encodeURIComponent(id)}/workflow-runtime`),
  approveWorkflowRelease: async (id, releaseId, digest) => req(`/api/projects/${encodeURIComponent(id)}/workflow-releases/${encodeURIComponent(releaseId)}/approve`, { method: 'POST', body: JSON.stringify({ digest }) }),
  getWorkflowReleaseSteps: async (id, releaseId) => req(`/api/projects/${encodeURIComponent(id)}/workflow-releases/${encodeURIComponent(releaseId)}/steps`),
  revokeWorkflowApproval: async (id, approvalId) => req(`/api/projects/${encodeURIComponent(id)}/workflow-approvals/${encodeURIComponent(approvalId)}/revoke`, { method: 'POST', body: '{}' }),
  listStudies: async (id) => req(`/api/projects/${encodeURIComponent(id)}/studies`),
  createStudy: async (id, body) => req(`/api/projects/${encodeURIComponent(id)}/studies`, { method: 'POST', body: JSON.stringify(body) }),
  closeStudy: async (id, studyId) => req(`/api/projects/${encodeURIComponent(id)}/studies/${encodeURIComponent(studyId)}/close`, { method: 'POST', body: '{}' }),
  listAgentRuns: async (id) => req(`/api/projects/${encodeURIComponent(id)}/agent-runs`),
  getAgentNotebook: async (id, { tab } = {}) => req(`/api/projects/${encodeURIComponent(id)}/agent-notebook${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`),
  agentRunTable: async (id, runId, { offset = 0, limit = 50, group, sort } = {}) => {
    const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    if (group) query.set('group', group);
    if (sort) query.set('sort', sort);
    return req(`/api/projects/${encodeURIComponent(id)}/agent-runs/${encodeURIComponent(runId)}/table?${query}`);
  },
  // A low-coverage result needs { acknowledgeCoverage: true, note } (the reason is kept with the decision).
  acceptAgentRun: async (id, runId, expectedAcceptedRunId, extra = {}) => req(`/api/projects/${encodeURIComponent(id)}/agent-runs/${encodeURIComponent(runId)}/accept`, { method: 'POST', body: JSON.stringify({ expectedAcceptedRunId, ...extra }) }),
  // onUnavailable runs if the browser gives up on the stream (it does not retry
  // a refused connection), so the caller can fall back to re-reading.
  subscribeAgentNotebook: (id, onChange, onUnavailable) => {
    if (typeof EventSource !== 'function') return undefined;
    const source = new EventSource(apiUrl(`/api/projects/${encodeURIComponent(id)}/agent-notebook/events`), {
      withCredentials: true,
    });
    source.addEventListener('notebook-changed', onChange);
    source.addEventListener('error', () => { if (source.readyState === EventSource.CLOSED) onUnavailable?.(); });
    return () => source.close();
  },
  listAgentSandboxes: async (id) => req(`/api/projects/${encodeURIComponent(id)}/agent-sandboxes`),
  createAgentSandbox: async (id, body) => req(`/api/projects/${encodeURIComponent(id)}/agent-sandboxes`, { method: 'POST', body: JSON.stringify(body) }),
  getAgentSandbox: async (id, sandboxId) => req(`/api/projects/${encodeURIComponent(id)}/agent-sandboxes/${encodeURIComponent(sandboxId)}`),
  closeAgentSandbox: async (id, sandboxId) => req(`/api/projects/${encodeURIComponent(id)}/agent-sandboxes/${encodeURIComponent(sandboxId)}/close`, { method: 'POST', body: '{}' }),
  reviewAgentSandboxRun: async (id, runId, decision, note) => req(`/api/projects/${encodeURIComponent(id)}/agent-sandbox-runs/${encodeURIComponent(runId)}/review`, { method: 'POST', body: JSON.stringify(note ? { decision, note } : { decision }) }),
  agentRunFigureUrl: (id, runId) => apiUrl(`/api/projects/${encodeURIComponent(id)}/agent-runs/${encodeURIComponent(runId)}/figure.png`),
  agentSandboxFileUrl: (id, runId, name, { download = false } = {}) => apiUrl(`/api/projects/${encodeURIComponent(id)}/agent-sandbox-runs/${encodeURIComponent(runId)}/files/${String(name).split('/').map(encodeURIComponent).join('/')}${download ? '?download=1' : ''}`),
  readAgentSandboxText: async (id, runId, name) => {
    const res = await fetch(apiUrl(`/api/projects/${encodeURIComponent(id)}/agent-sandbox-runs/${encodeURIComponent(runId)}/files/${String(name).split('/').map(encodeURIComponent).join('/')}`), { credentials: 'include' });
    if (!res.ok) throw new Error('The file could not be read.');
    return res.text();
  },
  listAgentReports: async (id) => req(`/api/projects/${encodeURIComponent(id)}/agent-reports`),
  getAgentReport: async (id, reportId) => req(`/api/projects/${encodeURIComponent(id)}/agent-reports/${encodeURIComponent(reportId)}`),
  reviewAgentReportSection: async (id, reportId, sectionId, decision, comment) => req(`/api/projects/${encodeURIComponent(id)}/agent-reports/${encodeURIComponent(reportId)}/reviews`, { method: 'POST', body: JSON.stringify({ sectionId, decision, ...(comment ? { comment } : {}) }) }),
  finalizeAgentReport: async (id, reportId, { acknowledgeLedgerGaps = false } = {}) => req(`/api/projects/${encodeURIComponent(id)}/agent-reports/${encodeURIComponent(reportId)}/finalize`, { method: 'POST', body: JSON.stringify(acknowledgeLedgerGaps ? { acknowledgeLedgerGaps: true } : {}) }),
  listAgentLedgers: async (id) => req(`/api/projects/${encodeURIComponent(id)}/agent-ledgers`),
  agentReportExportUrl: (id, reportId) => apiUrl(`/api/projects/${encodeURIComponent(id)}/agent-reports/${encodeURIComponent(reportId)}/export`),

  // Cache
  makeCacheKey: async (op, params, ver, pids) => {
    const res = await req('/api/db/cache-key', { method: 'POST', body: JSON.stringify({ operation: op, params, dataVersion: ver, parentIds: pids }) });
    return res.key;
  },
  dbMakeCacheKey: async (op, params, ver, pids) => {
    const res = await req('/api/db/cache-key', { method: 'POST', body: JSON.stringify({ operation: op, params, dataVersion: ver, parentIds: pids }) });
    return res.key;
  },
  getCachedResult: async (key) => req(`/api/db/cache/${key}`),
  dbGetCachedResult: async (key) => req(`/api/db/cache/${key}`),
  setCachedResult: async (key, pid, data) => req(`/api/db/cache/${key}`, { method: 'POST', body: JSON.stringify({ provenanceId: pid, resultData: data }) }),
  dbSetCachedResult: async (key, pid, data) => req(`/api/db/cache/${key}`, { method: 'POST', body: JSON.stringify({ provenanceId: pid, resultData: data }) }),
  clearCache: async () => req('/api/db/cache', { method: 'DELETE' }),
  dbClearCache: async () => req('/api/db/cache', { method: 'DELETE' }),

  // Theme
  setTheme: (_theme) => { /* No-op in browser, handled by CSS */ },

  // Diagnostics
  getRuntimeReadiness: requestRuntimeReadiness,
  getComputeRuntimeStatus,
  getRScriptPath: async () => {
    try {
      const result = await checkRuntimeDiagnostics();
      return result.rscriptPath;
    } catch {
      return 'Unknown';
    }
  },
  setRScriptPath: async () => ({ error: 'Rscript is configured on the server; browser clients cannot change it.' }),
  checkREnv: async () => {
    try {
      return await checkRuntimeDiagnostics();
    } catch (error) {
      return { error: formatRequestError(error) };
    }
  },
  restartPlumber: () => {},
  runRInstaller: () => {},
  onRInstallerOutput: () => () => {},
  onRInstallerDone: () => () => {},

  // Dialogs (Mocked or unsupported in web)
  openCsvDialog: async () => pickAndUploadFile('csv'),
  openDirectoryDialog: async () => pickAndUploadDirectory(),
  openMultiDirectoryDialog: async () => {
    const path = await pickAndUploadDirectory();
    return path ? [path] : [];
  },
  openDataFileDialog: async (kind) => pickAndUploadFile(kind),
  saveScriptDialog: async () => { alert("File dialogs are not supported in web mode yet."); return null; },
  openExportsFolder: async () => { alert("Cannot open local folders from web mode."); return false; },
  scan10xRoot: async () => { return { root: null, found: [] }; }
};
