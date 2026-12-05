import { useCallback, useEffect, useRef, useState } from 'react';

// Measure the chart's actual container, including sidebar and tab-layout changes.
// Ignore hidden cached tabs; their last usable width is kept until they reopen.
export function usePlotGeometry() {
  const [width, setWidth] = useState(600);
  const [element, setElement] = useState(null);
  const observerRef = useRef(null);
  const ref = useCallback(node => setElement(node), []);
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setWidth(previous => previous === next ? previous : next);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      observerRef.current = new ResizeObserver(measure);
      observerRef.current.observe(element);
    } else window.addEventListener('resize', measure);
    return () => {
      observerRef.current?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [element]);
  return { ref, width, compact: width < 480 };
}

// Rotation follows label density rather than a fixed angle for every dataset.
export function categoryTickAngle(labels = [], width = 600) {
  const values = Array.isArray(labels) ? labels : labels == null ? [] : [labels];
  const length = Math.max(1, ...values.map(label => String(label).length));
  return values.length * (length * 7 + 18) > width ? -45 : 0;
}

export function categoryPlotWidth(genes = [], clusters = []) {
  const symbols = Array.isArray(genes) ? genes : [genes];
  const groups = Array.isArray(clusters) ? clusters : [clusters];
  const labelWidth = Math.min(180, Math.max(0, ...symbols.map(gene => String(gene).length * 7)));
  return Math.max(240, labelWidth + groups.length * 30 + 110);
}

const labelPixels = labels => Math.max(0, ...(labels || []).map(label => String(label ?? '').length * 7));

// Size for a grid of categories (heatmap, dot plot): each cell stays roughly
// square between minCell and maxCell pixels, so a 2 x 3 grid is drawn small
// instead of being stretched to fill the page like a 12 x 12 one. Returns the
// plot's pixel width/height and margins; a grid wider than `available`
// scrolls instead of shrinking cells below minCell.
export function categoryGridSize({
  rows = [], columns = [], available = 600, minCell = 18, maxCell = 44,
  top = 36, right = 16, bottomExtra = 0, rotateColumns,
} = {}) {
  const rowLabels = Array.isArray(rows) ? rows : [rows];
  const columnLabels = Array.isArray(columns) ? columns : [columns];
  const nRows = Math.max(1, rowLabels.length);
  const nCols = Math.max(1, columnLabels.length);
  const left = 44 + Math.min(180, labelPixels(rowLabels));
  const fit = Math.floor((Math.max(available, 0) - left - right) / nCols);
  const cell = Math.max(minCell, Math.min(maxCell, fit, Math.floor(620 / nRows) || minCell));
  const rotated = rotateColumns ?? nCols * (labelPixels(columnLabels) + 12) > nCols * cell + 40;
  const bottom = 56 + bottomExtra + (rotated ? Math.min(110, Math.round(labelPixels(columnLabels) * 0.71)) : 0);
  return {
    width: left + right + nCols * cell,
    height: top + bottom + nRows * cell,
    cell,
    tickangle: rotated ? -45 : 0,
    margin: { l: left, r: right, t: top, b: bottom },
  };
}
