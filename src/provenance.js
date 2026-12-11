// `electronAPI` is the historical name of the browser API facade in src/api.js.
const api = typeof window !== 'undefined' ? window.electronAPI : null;
const memStore = new Map();

export async function saveProvenance(envelope) {
  if (!envelope?.provenance?.id) return null;

  memStore.set(envelope.provenance.id, envelope);

  if (api?.saveProvenance) {
    await api.saveProvenance(envelope);
  }
  return envelope.provenance.id;
}

export async function getProvenance(id) {
  if (memStore.has(id)) return memStore.get(id).provenance;

  if (api?.getProvenance) {
    return await api.getProvenance(id);
  }
  return null;
}

export async function loadPersistedProvenance() {
  if (!api?.getAllProvenance) return [];
  const records = await api.getAllProvenance();
  return records || [];
}

export async function getProvenanceChain(id) {
  if (api?.getProvenanceChain) {
    return await api.getProvenanceChain(id);
  }
  const prov = await getProvenance(id);
  return prov ? [prov] : [];
}

export async function makeCacheKey(operation, params, dataVersion, parentIds = []) {
  if (api?.makeCacheKey) {
    return await api.makeCacheKey(operation, params, dataVersion, parentIds);
  }
  return `${operation}-${JSON.stringify(params)}-${dataVersion}-${JSON.stringify(parentIds)}`;
}

export async function getCachedResult(cacheKey) {
  if (api?.getCachedResult) {
    return await api.getCachedResult(cacheKey);
  }
  return null;
}

// The server takes cache entries up to 100 KB. Bigger results (3D UMAP
// coordinates, long tables) are not cached: they are read again from the
// saved analysis instead, so nothing is lost.
export const MAX_CACHED_RESULT_BYTES = 96 * 1024;

// Returns true when the result was cached.
export async function setCachedResult(cacheKey, provenanceId, resultData) {
  if (!api?.setCachedResult) return false;
  const size = new TextEncoder().encode(JSON.stringify(resultData ?? null)).length;
  if (size > MAX_CACHED_RESULT_BYTES) return false;
  await api.setCachedResult(cacheKey, provenanceId, resultData);
  return true;
}
