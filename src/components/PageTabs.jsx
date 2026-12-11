import React from 'react';

// Page-level tabs for long pages that hold several independent tools. Panels
// stay mounted while hidden, so drafts, uploads and polling survive switching.
// Styling matches the analysis-approach tabs in the Seurat workflow panel.

// Fade whichever edge has more tabs beyond it, so a clipped tab row reads as
// scrollable on narrow screens.
function edgeMask(start, end) {
  if (!start && !end) return undefined;
  const left = start ? 'transparent, black 1.5rem' : 'black';
  const right = end ? 'black calc(100% - 1.5rem), transparent' : 'black';
  return `linear-gradient(to right, ${left}, ${right})`;
}

export function PageTabs({ label, idPrefix, tabs, selected, onSelect, className = '' }) {
  const refs = React.useRef(new Map());
  const listRef = React.useRef(null);
  const [overflow, setOverflow] = React.useState({ start: false, end: false });
  const measure = React.useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const start = list.scrollLeft > 1;
    const end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
    setOverflow(current => (current.start === start && current.end === end ? current : { start, end }));
  }, []);
  React.useEffect(() => {
    measure();
    if (typeof ResizeObserver === 'undefined' || !listRef.current) return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [measure, tabs.length]);
  // Keep the selected tab fully visible by scrolling the tab row only; the
  // page itself must not move.
  React.useEffect(() => {
    const list = listRef.current, tab = refs.current.get(selected);
    if (!list || !tab) return;
    const left = tab.offsetLeft - list.offsetLeft, right = left + tab.offsetWidth;
    if (left < list.scrollLeft) list.scrollLeft = left;
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth;
  }, [selected]);
  const mask = edgeMask(overflow.start, overflow.end);
  const move = (event, index) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    let next = null;
    if (step) next = (index + step + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    onSelect(tabs[next].id);
    refs.current.get(tabs[next].id)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} ref={listRef} onScroll={measure}
      style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
      className={`flex overflow-x-auto overflow-y-hidden border-b border-border custom-scrollbar ${className}`}>
      {tabs.map((tab, index) => {
        const active = tab.id === selected;
        return (
          <button key={tab.id} type="button" role="tab" id={`${idPrefix}-${tab.id}-tab`}
            ref={element => { if (element) refs.current.set(tab.id, element); else refs.current.delete(tab.id); }}
            aria-controls={`${idPrefix}-${tab.id}-panel`} aria-selected={active} tabIndex={active ? 0 : -1}
            onKeyDown={event => move(event, index)} onClick={() => onSelect(tab.id)}
            className={`-mb-px flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 text-sm font-semibold transition-colors sm:px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${active ? 'border-primary text-primary' : 'border-transparent text-textMuted hover:border-border hover:text-text'}`}>
            {tab.label}
            {tab.count > 0 && <span className="rounded-full bg-primary/10 px-1.5 text-xs font-medium tabular-nums text-text">{tab.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// The minimum height keeps the page from shrinking when a short panel is
// chosen, which would clamp the scroll position and pull the tab row out from
// under the pointer.
export function TabPanel({ idPrefix, id, selected, children, className = '' }) {
  return (
    <div role="tabpanel" id={`${idPrefix}-${id}-panel`} aria-labelledby={`${idPrefix}-${id}-tab`}
      hidden={selected !== id} className={`min-h-[70vh] ${className}`}>
      {children}
    </div>
  );
}
