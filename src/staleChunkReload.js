// After a new version is deployed, an open tab still references the previous
// build's chunk names, which no longer exist on the server. Reload once to pick
// up the new build instead of showing an error; the guard prevents a loop when
// the chunk is missing for some other reason.
const RELOAD_GUARD_KEY = 'cairn:chunk-reload';
const RELOAD_GUARD_MS = 60000;

export function isStaleChunkError(error) {
  const message = String(error && error.message ? error.message : error || '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(message);
}

export function reloadForNewBuild({ storage = globalThis.sessionStorage, location = globalThis.location, now = Date.now() } = {}) {
  try {
    const last = Number(storage.getItem(RELOAD_GUARD_KEY)) || 0;
    if (last && now - last < RELOAD_GUARD_MS) return false;
    storage.setItem(RELOAD_GUARD_KEY, String(now));
  } catch { /* storage blocked: still try once */ }
  location.reload();
  return true;
}

export function installStaleChunkReload(target = globalThis.window) {
  target.addEventListener('vite:preloadError', (event) => {
    if (reloadForNewBuild()) event.preventDefault();
  });
}
