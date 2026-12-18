// Plain names for the cell information columns Seurat and this app create.
// The raw column name stays visible next to it for people who know it.
const KNOWN = {
  'orig.ident': 'Sample name from the original file',
  nCount_RNA: 'RNA counts per cell',
  nFeature_RNA: 'Genes detected per cell',
  'percent.mt': 'Mitochondrial RNA (%)',
  seurat_clusters: 'Clusters (latest run)',
  sample_id: 'Sample',
  condition: 'Condition',
  donor_code: 'Donor',
  batch: 'Batch',
  nCount_SCT: 'RNA counts after SCTransform',
  nFeature_SCT: 'Genes detected after SCTransform',
};

export function friendlyColumnName(name) {
  const raw = String(name ?? '');
  if (KNOWN[raw]) return KNOWN[raw];
  const resolution = raw.match(/^[A-Za-z]+_snn_res\.([0-9.]+)$/);
  if (resolution) return `Clusters at resolution ${resolution[1]}`;
  return null;
}
