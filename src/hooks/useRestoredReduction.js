import { useCallback, useEffect, useRef, useState } from 'react';
import { isTransientComputeBusy, publicErrorMessage, responseError } from '../publicError';

// Saving a version right after a step can hold R for tens of seconds, so a
// busy R is waited out for about a minute before anything is reported.
const BUSY_RETRY_ATTEMPTS = 35;

// A stored browser result cannot establish what exists in the active R object.
// Read the current reduction without entering the analysis/provenance path.
export function useRestoredReduction({ callApi, reduction, contextKey, enabled, onResult, onReset, groupBy = '', image = '' }) {
  const callbacks = useRef({ callApi, onResult, onReset });
  const generation = useRef(0);
  const controller = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ key: null, loading: false, missing: false, error: null });

  useEffect(() => { callbacks.current = { callApi, onResult, onReset }; }, [callApi, onResult, onReset]);
  useEffect(() => {
    const token = ++generation.current;
    const request = new AbortController();
    controller.current = request;
    callbacks.current.onReset?.();
    setState({ key: contextKey, loading: !!enabled, missing: false, error: null });
    if (enabled) {
      (async () => {
        try {
          let data;
          // A superseded read is aborted here, but R still finishes it and the
          // server holds the shared R slot until R confirms it is idle. Allow
          // several seconds of backoff so that brief fence does not surface as
          // an error.
          for (let retry = 0; retry < BUSY_RETRY_ATTEMPTS; retry += 1) {
            const groupQuery = (groupBy ? `&group_by=${encodeURIComponent(groupBy)}` : '')
              + (image ? `&image=${encodeURIComponent(image)}` : '');
            data = await callbacks.current.callApi(`/reduction-results?reduction=${reduction}${groupQuery}`,
              { signal: request.signal }, { useCache: false });
            if (generation.current !== token || request.signal.aborted) return;
            if (!isTransientComputeBusy(data?.error) || retry === BUSY_RETRY_ATTEMPTS - 1) break;
            await new Promise(resolve => window.setTimeout(resolve, Math.min(300 * (retry + 1), 2000)));
          }
          if (generation.current !== token || request.signal.aborted) return;
          if (data?.error && isTransientComputeBusy(data.error)) {
            throw Object.assign(new Error('The analysis server is still busy, so the saved result has not loaded yet.'), { busy: true });
          }
          if (data?.error) throw responseError(data);
          const exists = data?.result?.exists !== false && !!data?.result;
          if (exists) callbacks.current.onResult?.(data);
          setState({ key: contextKey, loading: false, missing: !exists, error: null });
        } catch (error) {
          if (generation.current !== token || request.signal.aborted) return;
          setState({ key: contextKey, loading: false, missing: false,
            error: error?.busy ? error.message : publicErrorMessage(error, 'The existing result could not be loaded. Try again.') });
        }
      })();
    }
    return () => { request.abort(); generation.current += 1; };
  }, [contextKey, enabled, reduction, attempt, groupBy, image]);

  const invalidate = useCallback(() => {
    generation.current += 1;
    controller.current?.abort();
    setState(previous => ({ ...previous, loading: false, error: null }));
  }, []);
  const retry = useCallback(() => setAttempt(previous => previous + 1), []);
  return { ...(state.key === contextKey ? state : { loading: !!enabled, missing: false, error: null }), invalidate, retry };
}
