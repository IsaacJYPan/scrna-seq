import { useEffect, useState } from 'react';
import { apiUrl } from '../api';

const POLL_MS = 30000;

// The signed-in user's compute runner as the header shows it: which computer
// analyses run on and whether it is online. `mode` is the server's compute mode
// ('server' means runners are not used and the header keeps its server label).
export function summarizeRunners(data) {
  if (!data || typeof data !== 'object') return null;
  const mode = typeof data.computeMode === 'string' ? data.computeMode : 'server';
  if (mode === 'server') return { mode, runner: null };
  const runners = Array.isArray(data.runners) ? data.runners : [];
  const runner = runners.find((item) => item && item.isDefault) || null;
  return { mode, runner: runner ? { id: runner.id, name: runner.name, online: Boolean(runner.online) } : null };
}

// `key` is any value that is set once someone is signed in (a user or project
// id); the runner list is fetched while it is set and refetched when it changes.
export default function useComputeRunner(key) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!key || typeof fetch !== 'function') return undefined;
    let cancelled = false;
    let timer = null;
    const load = async () => {
      try {
        const response = await fetch(apiUrl('/api/runners'), { credentials: 'include', headers: { 'X-Cairn-Csrf': '1' } });
        if (!response.ok) return;
        const summary = summarizeRunners(await response.json());
        if (!cancelled) setState(summary);
      } catch {
        /* the header keeps its last known state */
      } finally {
        if (!cancelled) timer = window.setTimeout(load, POLL_MS);
      }
    };
    const onFocus = () => { window.clearTimeout(timer); load(); };
    load();
    window.addEventListener('focus', onFocus);
    window.addEventListener('cairn:runners-changed', onFocus);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('cairn:runners-changed', onFocus);
    };
  }, [key]);
  return state;
}
