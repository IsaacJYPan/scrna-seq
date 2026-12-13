// Like setInterval, but skips ticks while the page is hidden (a background
// tab or minimized window) and runs once as soon as it is shown again, so
// status polls do not keep the server busy for tabs nobody is looking at.
// Returns a function that stops it.
export function visibleInterval(callback, ms) {
  const hidden = () => typeof document !== 'undefined' && document.hidden === true;
  let missed = false;
  const id = setInterval(() => {
    if (hidden()) { missed = true; return; }
    callback();
  }, ms);
  const onVisibility = () => {
    if (!hidden() && missed) { missed = false; callback(); }
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  return () => {
    clearInterval(id);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  };
}
