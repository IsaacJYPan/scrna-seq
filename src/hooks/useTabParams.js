import { useState, useEffect, useRef, useCallback } from 'react';

const TAB_PARAMS_EVENT = 'cairn-tab-params';

// Same settings, whatever order the fields are in. Pages reading the same
// step's settings can list different defaults, so their objects can hold the
// same values with keys in a different order.
function sameSettings(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key)
    && JSON.stringify(a[key]) === JSON.stringify(b[key]));
}

// Every field this page holds is already stored with the same value. A page
// listing fewer defaults must not overwrite fields another page stored.
function alreadyStored(params, stored) {
  if (!stored || typeof stored !== 'object' || !params || typeof params !== 'object') return false;
  return Object.keys(params).every((key) => Object.prototype.hasOwnProperty.call(stored, key)
    && JSON.stringify(params[key]) === JSON.stringify(stored[key]));
}

function parseSettings(serialized) {
  try { return JSON.parse(serialized); } catch { return undefined; }
}

function paramsKey(step, email, objectId) {
  return email && objectId
    ? `cairn_params_${step}_${email.replace(/[^a-zA-Z0-9]/g, '_')}_${objectId}`
    : null;
}

/**
 * Saving an analysis creates a new version with a new object id. Carry every
 * step's settings to it, so pages keep showing the settings that were used
 * (and any typed while the save ran) instead of falling back to defaults.
 * Settings already stored for the new version are kept.
 */
export function carryTabParams(email, fromObjectId, toObjectId, storage = globalThis.localStorage) {
  if (!email || !fromObjectId || !toObjectId || fromObjectId === toObjectId || !storage) return 0;
  const prefix = 'cairn_params_';
  const suffix = `_${email.replace(/[^a-zA-Z0-9]/g, '_')}_${fromObjectId}`;
  let copied = 0;
  try {
    const keys = [];
    for (let index = 0; index < storage.length; index += 1) keys.push(storage.key(index));
    for (const key of keys) {
      if (!key || !key.startsWith(prefix) || !key.endsWith(suffix)) continue;
      const step = key.slice(prefix.length, key.length - suffix.length);
      const target = paramsKey(step, email, toObjectId);
      if (storage.getItem(target) !== null) continue;
      storage.setItem(target, storage.getItem(key));
      copied += 1;
    }
  } catch {
    // Storage unavailable: pages fall back to their defaults.
  }
  return copied;
}

/**
 * Persist tab-level parameters in localStorage, scoped per user + object.
 *
 * @param {string} step      - Unique step name, e.g. 'qc', 'pca', 'cluster'
 * @param {string} email     - Current user email (null if not logged in)
 * @param {string} objectId  - Active dataset object ID (null if none)
 * @param {object} defaults  - Default parameter values
 * @returns [params, setParam] where setParam(key, value) updates one field
 */
export function useTabParams(step, email, objectId, defaults) {
  const storageKey = paramsKey(step, email, objectId);

  // Read saved params once on mount (merged with defaults so new fields always have a value)
  const [params, setParams] = useState(() => {
    if (!storageKey) return defaults;
    try {
      const saved = localStorage.getItem(storageKey);
      return saved ? { ...defaults, ...JSON.parse(saved) } : defaults;
    } catch {
      return defaults;
    }
  });

  // Track the last key we loaded so we can reload when the object changes
  const lastKeyRef = useRef(storageKey);

  // Reload when user/object changes (e.g. switching active dataset)
  useEffect(() => {
    if (storageKey === lastKeyRef.current) return;
    lastKeyRef.current = storageKey;
    if (!storageKey) {
      setParams(defaults);
      return;
    }
    try {
      const saved = localStorage.getItem(storageKey);
      setParams(saved ? { ...defaults, ...JSON.parse(saved) } : defaults);
    } catch {
      setParams(defaults);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  // Persist on every change, and tell other pages reading the same settings
  // (pages stay mounted, so Cluster must see a component count chosen on PCA).
  useEffect(() => {
    if (!storageKey) return;
    const serialized = JSON.stringify(params);
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored === serialized || alreadyStored(params, parseSettings(stored))) return;
      localStorage.setItem(storageKey, serialized);
    } catch {
      return; // quota exceeded — fail silently
    }
    window.dispatchEvent(new CustomEvent(TAB_PARAMS_EVENT, { detail: { storageKey, serialized } }));
  }, [storageKey, params]);

  useEffect(() => {
    if (!storageKey) return undefined;
    const onChange = (event) => {
      if (event.detail?.storageKey !== storageKey) return;
      const incoming = parseSettings(event.detail.serialized);
      if (!incoming || typeof incoming !== 'object') return;
      setParams((current) => {
        const next = { ...current, ...incoming };
        return sameSettings(next, current) ? current : next;
      });
    };
    window.addEventListener(TAB_PARAMS_EVENT, onChange);
    return () => window.removeEventListener(TAB_PARAMS_EVENT, onChange);
  }, [storageKey]);

  // Convenience updater: setParam('key', value)
  const setParam = useCallback((key, value) => {
    setParams(prev => ({ ...prev, [key]: value }));
  }, []);

  return [params, setParam, setParams];
}
