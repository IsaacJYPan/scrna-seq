// Figure sizes. Text in a saved figure is set in points, so it only reads
// right at the size the figure is printed. "Fit the plot" sizes a figure to
// its content (genes, groups, panels) for exploring; the journal presets fix
// the width to a column and leave the height to the content.

const MM_PER_IN = 25.4;
export const mmToIn = (mm) => Math.round((mm / MM_PER_IN) * 100) / 100;
export const inToMm = (inches) => Math.round(inches * MM_PER_IN);

export const SIZE_PRESETS = [
  { id: 'auto', label: 'Fit the plot', hint: 'Sized to its genes, groups and panels.', fontSize: 11 },
  { id: 'single', label: 'Journal: single column', width: mmToIn(89), hint: '89 mm wide', fontSize: 7 },
  { id: 'onehalf', label: 'Journal: 1.5 columns', width: mmToIn(120), hint: '120 mm wide', fontSize: 7 },
  { id: 'double', label: 'Journal: full width', width: mmToIn(183), hint: '183 mm wide', fontSize: 7 },
  { id: 'slide', label: 'Slide (16:9)', width: 10, height: 5.63, hint: '10 × 5.6 in', fontSize: 14 },
  { id: 'custom', label: 'Custom size', hint: 'Type a width and height.' },
];

export const MIN_SIZE_IN = 1;
export const MAX_SIZE_IN = 12;
const clamp = (value) => Math.round(Math.min(MAX_SIZE_IN, Math.max(MIN_SIZE_IN, value)) * 100) / 100;

function panelGrid(count, ncol) {
  const n = Math.max(1, count);
  const cols = Math.max(1, Math.min(n, Number(ncol) || Math.min(n, 3)));
  return { cols, rows: Math.ceil(n / cols) };
}

// Width for "Fit the plot": wide enough for the content, never a fixed 8 in.
function fittedWidth(plotType, { features = [], groups = 0, ncol } = {}) {
  const nFeatures = Math.max(1, features.length);
  switch (plotType) {
    case 'DotPlot':
      // Genes along x at ~0.3 in each, plus group labels and the two legends.
      return clamp(3.2 + 0.3 * nFeatures);
    case 'Heatmap':
      // Cells along x; a heatmap reads best wide.
      return clamp(6);
    case 'FeaturePlot': {
      const { cols } = panelGrid(nFeatures, ncol);
      return clamp(cols * 2.6);
    }
    case 'Violin': {
      // Each panel: the y axis, then ~0.35 in per group of violins.
      const { cols } = panelGrid(nFeatures, ncol);
      return clamp(cols * Math.max(2.2, 0.9 + 0.35 * (groups > 0 ? groups : 6)));
    }
    default:
      return clamp(groups > 12 ? 6 : 5);
  }
}

// Height that keeps each panel or cell its natural shape at `width`.
export function suggestedHeight(plotType, width, { features = [], groups = 0, panels = 1, ncol, legend = 'right', fontSize = 12 } = {}) {
  const nFeatures = Math.max(1, features.length);
  const nGroups = groups > 0 ? groups : 8;
  switch (plotType) {
    case 'DotPlot':
      // Groups along y at ~0.25 in, plus the slanted gene labels; never
      // shorter than the stacked size and colour legends, which scale with text.
      return clamp(Math.max(2.6, 3.5 * (fontSize / 12), 1.4 + 0.25 * nGroups));
    case 'Heatmap':
      // Genes along y at ~0.11 in (top markers per group), plus the group bar.
      return clamp(1.2 + 0.11 * Math.max(nFeatures, nGroups * 5));
    case 'FeaturePlot': {
      const { cols, rows } = panelGrid(nFeatures, ncol);
      return clamp((rows * width) / cols * 0.85);
    }
    case 'Violin': {
      // Violins read by height, so each row of panels keeps ~2.2 in whatever
      // the width, plus room for slanted group names when there are many.
      const { rows } = panelGrid(nFeatures, ncol);
      return clamp(rows * (2.2 + (nGroups > 8 ? 0.4 : 0)) * Math.max(1, fontSize / 11));
    }
    default: {
      // UMAP: square panels; a legend on the right takes ~1.3 in of width.
      const { cols, rows } = panelGrid(panels, ncol);
      const side = legend === 'right' || legend === 'left' ? 1.3 : 0;
      const bottom = legend === 'bottom' || legend === 'top' ? 0.8 : 0;
      return clamp((rows * Math.max(1, width - side)) / cols + bottom);
    }
  }
}

// Width and height for a preset; null for custom (the person's own numbers).
export function presetSize(presetId, plotType, content = {}) {
  const preset = SIZE_PRESETS.find((item) => item.id === presetId);
  if (!preset || preset.id === 'custom') return null;
  const width = preset.width ?? fittedWidth(plotType, content);
  const height = preset.height ?? suggestedHeight(plotType, width, { ...content, fontSize: preset.fontSize ?? content.fontSize });
  return { width: clamp(width), height };
}

// The preview is drawn at the export size so text and points look as they
// will in print; only its resolution is lowered to keep it quick.
export function previewResolution(width, height) {
  return Math.max(48, Math.min(150, Math.floor(1100 / Math.max(width, height, 1))));
}
