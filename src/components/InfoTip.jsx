import React, { useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';

// Background that is worth reading once but not every visit (how a feature
// works, provenance, policy) sits behind a small info icon instead of in the
// page. Hovering or focusing the icon shows it, clicking pins it open, and
// Escape or a click elsewhere closes it.
export default function InfoTip({ children, label = 'More information', align = 'left', size = 14, className = '' }) {
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef(null);
  useEffect(() => {
    if (!pinned) return undefined;
    const close = (event) => { if (!rootRef.current?.contains(event.target)) setPinned(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [pinned]);
  if (!children) return null;
  const side = align === 'right' ? 'right-0' : 'left-0';
  return (
    <span ref={rootRef} className={`group relative inline-flex align-middle ${className}`}
      onKeyDown={(event) => { if (event.key === 'Escape') setPinned(false); }}>
      <button type="button" aria-label={label} aria-expanded={pinned} title={label}
        onClick={() => setPinned((open) => !open)}
        className="inline-flex items-center rounded-full p-0.5 text-textMuted hover:bg-primary/10 hover:text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        <Info size={size} aria-hidden="true" />
      </button>
      <span role="tooltip"
        className={`${pinned ? 'block' : 'hidden'} absolute ${side} top-full z-30 w-[22rem] max-w-[80vw] pt-1 group-hover:block group-focus-within:block`}>
        <span className="block space-y-1.5 rounded-md border border-border bg-surface p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-textMuted shadow-lg">
          {children}
        </span>
      </span>
    </span>
  );
}
