import { useEffect, useState } from 'react';

function storedTheme() {
  try {
    return localStorage.getItem('theme') || 'light';
  } catch {
    return 'light';
  }
}

// Persists the light/dark choice, applies it to the document, and tells the
// desktop shell so native chrome matches.
export function useTheme() {
  const [theme, setTheme] = useState(storedTheme);
  useEffect(() => {
    try { localStorage.setItem('theme', theme); } catch { /* storage unavailable */ }
    // Colour transitions of different lengths would otherwise show a
    // half-switched interface; switch every surface in the same frame.
    const root = document.documentElement;
    root.classList.add('theme-switching');
    if (theme === 'dark') root.setAttribute('data-theme', 'dark');
    else root.removeAttribute('data-theme');
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => root.classList.remove('theme-switching')); });
    if (window.electronAPI && window.electronAPI.setTheme) {
      window.electronAPI.setTheme(theme);
    }
    return () => { cancelAnimationFrame(frame); root.classList.remove('theme-switching'); };
  }, [theme]);
  return [theme, setTheme];
}
