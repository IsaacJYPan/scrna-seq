// Saved figures keep their internal type names; people see these.
const TYPE_LABELS = { UMAP: 'UMAP', FeaturePlot: 'Feature plot', DotPlot: 'Dot plot', Heatmap: 'Heatmap', Violin: 'Violin plot', All: 'All' };

export function plotTypeLabel(type) {
  return TYPE_LABELS[type] || type;
}
