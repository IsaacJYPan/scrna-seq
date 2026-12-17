// Display grouping only. The execution catalog retains its original identifiers.
export const categories = ['QC & exploration', 'Cells & integration', 'Group comparisons',
  'Programs & trajectories', 'Communication', 'Spatial'];

export function methodCategory(key) {
  if (/^(communication-|compare-cellchat|spatial-ligand-receptor)/.test(key)) return categories[4];
  if (/^(spatial|visium|xenium|niche)-/.test(key)) return categories[5];
  if (/^(qc|doublets|ambient|demultiplex|normalize|variance|sample-mds|gene-figures)/.test(key)) return categories[0];
  if (/^(subset|recluster|label|annotate|integration|cluster|transfer|multimodal|replication|characterize)/.test(key)) return categories[1];
  if (/^(abundance|paired|pseudobulk|design|donor|composition|timecourse|longitudinal|clonotype|sample-diversity|differential)/.test(key)) return categories[2];
  return categories[3];
}
