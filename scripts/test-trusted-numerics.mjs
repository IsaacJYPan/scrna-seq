#!/usr/bin/env node
// Run each numerical fixture in its own R process from the repository root.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const fixtures = [
  'communication_nichenet',
  'spatial_icp',
  'composition_permanova',
  'pseudobulk_curvature',
  'xenium_transcripts',
  'expression_cbs',
  "hd_region",
  'differential_mast',
  'clonotype_expansion',
  'xenium_geometry',
  'spatial_centrality',
  'communication_permutation',
  'doublets_scdblfinder',
  'characterize_groups',
  'spatial_local_moran',
  'annotate_singler',
  'recluster_integrate',
  'ambient_decontx',
  'spatial_banksy',
  'gene_figures',
  'spatial_svg',
  'label_clusters',
  'spatial_niches',
  'timecourse_interaction',
  'pathway_go_ora',
  'pathway_fry',
  'pseudobulk_de',
  'abundance_propeller',
  'abundance_trend',
  'cell_cycle',
  'integration_fastmnn',
  'velocity_kinetics',
  'spatial_ligand_receptor',
  'module_score',
  'sample_mds',
  'communication_pseudobulk',
  'chromosome_expression',
  'trajectory_branches',
  'pseudobulk_lrt',
  'visium_hd_segments',
  'spatial_cross_l',
  'xenium_controls',
  'spatial_register',
  'spatial_sparkx',
  'integration_lisi',
  'network_genie3',
  'ambient_soupx',
  'qc_emptydrops',
  'multimodal_wnn',
  'qc_scuttle',
  'clonotype_overlap',
  'spatial_gradient',
  'pathway_camera',
  'pseudobulk_treat',
  'demultiplex_hto',
  'communication_natmi',
  'cluster_stability',
  'compare_cellchat',
  'design_deseq2',
  'diffusion_map',
  'doublets_finder',
  'longitudinal_voom',
  'niche_abundance',
  'normalize_scran',
  'paired_abundance',
  'sample_diversity',
  'sample_dorothea',
  'sample_gsva',
  'sample_progeny',
  'score_aucell',
  'spatial_cooccurrence',
  'spatial_enrichment',
  'spatial_rctd',
  'spatial_ripley',
  'transfer_labels',
  'trusted_batch',
  'variance_scran',
  'visium_hd_resolution',
  'visium_hd_sketch',
  'xenium_qc',
];
const failed = [];
for (const name of fixtures) {
  const path = `r-backend/tests/test_${name}.R`;
  const result = spawnSync('Rscript', [path], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) failed.push(name);
  console.log(`${result.status === 0 ? 'PASS' : 'FAIL'} ${path}`);
}
if (failed.length) {
  console.error('Failed fixtures', failed.join(', '));
  process.exitCode = 1;
}
