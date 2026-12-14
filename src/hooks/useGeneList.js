import { useEffect, useState } from 'react';
import { readWhileBusy } from './useObjectInfo';

// The API callback is scoped to the live workspace. Keep only its latest
// gene list, sharing the request even when several plot pages mount together.
const lists = new WeakMap();

export function useGeneList({ callApi, sessionReady, datasetInfo, objectId, rSessionId, currentWs, currentProvId }) {
  const [genes, setGenes] = useState([]);
  const key = JSON.stringify([rSessionId, objectId ?? datasetInfo?.id, currentWs?.dataVersion,
    currentProvId, datasetInfo?.active_assay]);
  useEffect(() => {
    setGenes([]);
    if (!sessionReady || !datasetInfo || !callApi) return undefined;
    let entry = lists.get(callApi);
    if (entry?.key !== key || entry.dataset !== datasetInfo) {
      entry = { key, dataset: datasetInfo, readers: 0 };
      lists.set(callApi, entry);
      entry.promise = readWhileBusy(callApi, '/genes', () => entry.readers > 0, {}, { useCache: false })
        .catch(() => null)
        .then(response => {
          if (Array.isArray(response?.genes)) return response.genes;
          if (lists.get(callApi) === entry) lists.delete(callApi);
          return [];
        });
    }
    entry.readers += 1;
    let live = true;
    entry.promise.then(values => { if (live) setGenes(values); });
    return () => {
      live = false;
      entry.readers -= 1;
      if (!entry.readers && lists.get(callApi) === entry) lists.delete(callApi);
    };
  }, [callApi, datasetInfo, sessionReady, key]);
  return genes;
}
