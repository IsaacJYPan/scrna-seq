import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';

// Hover or focus for a preview. Click to keep it open while moving the pointer.
export default function InfoTip({ children, label = 'More information', align = 'left', size = 14, className = '' }) {
  const [pinned, setPinned] = useState(false);
  const [preview, setPreview] = useState(false);
  const rootRef = useRef(null);
  const tipRef = useRef(null);
  const id = useId();
  const open = pinned || preview;
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!open || !tip) return undefined;
    const fit = () => {
      tip.style.transform = '';
      const { left, right } = tip.getBoundingClientRect();
      const offset = Math.max(8 - left, Math.min(0, window.innerWidth - 8 - right));
      tip.style.transform = `translateX(${offset}px)`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open, align]);
  useEffect(() => {
    if (!open) return undefined;
    const close = event => {
      if (event.type === 'keydown' ? event.key !== 'Escape' : rootRef.current?.contains(event.target)) return;
      setPinned(false);
      setPreview(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  if (!children) return null;
  const side = align === 'right' ? 'right-0' : 'left-0';
  return (
    <span ref={rootRef} className={`relative inline-flex align-middle ${className}`}
      onMouseEnter={() => setPreview(true)} onMouseLeave={() => setPreview(false)}>
      <button type="button" aria-label={label} aria-expanded={open} aria-describedby={id}
        onFocus={() => setPreview(true)} onBlur={() => setPreview(false)}
        onClick={() => { setPinned(!pinned); setPreview(false); }}
        className="inline-flex items-center rounded-full p-0.5 text-textMuted hover:bg-primary/10 hover:text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        <Info size={size} aria-hidden="true" />
      </button>
      <span role="tooltip" id={id} ref={tipRef}
        className={`${open ? 'block' : 'hidden'} absolute ${side} top-full z-30 w-[22rem] max-w-[80vw] pt-1`}>
        <span className="block space-y-1.5 rounded-md border border-border bg-surface p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-textMuted shadow-lg">
          {children}
        </span>
      </span>
    </span>
  );
}
