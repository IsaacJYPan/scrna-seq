# Single-cell and spatial workflow guide

[GitHub snapshot](https://github.com/IsaacJYPan/scrna-seq/tree/2baa0e09d6cd544075e5f9b36188290d7a805b89) · 120 catalog entries grouped by primary analysis task. Each entry appears once. The branch adds 104 workflows to the 16 already on main at c970ad8. Workflow counts include separate statistical tests, diagnostics and preparatory steps. Built-ins and combinations are excluded.

## Choosing a workflow

Start with the [study design](study-designs.md). Use donors as independent replicates for donor-level comparisons. For spatial data, record which fields and sections share a donor. For a single specimen, interpret maps, cell scores and predicted interactions descriptively.

## Remaining gaps at this snapshot

- **Inputs.** Reference mapping and deconvolution use [prepared bundles](../trusted-methods/README.md). Full-section HD aggregation requires existing segment labels. The stain workflow accepts aligned regions. Raw whole-slide segmentation and deformable image registration remain open.
- **Models.** The catalog supports specific paired, longitudinal, continuous and interaction designs. More flexible combinations of covariates and random effects need separate review. Predicted communication depends on species-matched priors. Full-network validation and broader MultiNicheNet population panels remain open.
- **Validation.** Local tests cover simulated effects and invalid designs. Independent patient data and full-scale databases remain important checks. The production R image build was blocked by CRAN access. See the [verification log](method-coverage.md) for individual results and limitations.

## QC and preprocessing (13)

- **Ambient RNA correction (decontX)** · [ambient-decontx](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/ambient-decontx.R) · [Reference](https://bioconductor.org/packages/release/bioc/vignettes/celda/inst/doc/decontX.html)
  Estimates per-cell ambient RNA contamination with celda's decontX and stores decontaminated counts as a new assay or in place of the original counts.
- **SoupX ambient RNA correction** · [ambient-soupx](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/ambient-soupx.R) · [Reference](https://github.com/constantAmateur/SoupX/blob/8d89492306a7e82a79a3c0588b806d5127f2003c/vignettes/pbmcTutorial.Rmd)
  Estimate ambient RNA from untested droplets and correct the called cells from one complete EmptyDrops result.
- **Cell hashing with HTODemux** · [demultiplex-hto](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/demultiplex-hto.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/hashing_vignette.Rmd)
  Identify hashtag singlets, cross-tag doublets and negatives in one multiplexed capture with a raw hashtag assay.
- **DoubletFinder by capture** · [doublets-finder](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/doublets-finder.R) · [Reference](https://github.com/chris-mcginnis-ucsf/DoubletFinder/blob/1b244d8f0d54b4b1cb4365639931bbb16f01e1cd/README.md)
  Estimate artificial-neighbor fractions from RNA counts separately per capture. Set the expected doublet rate and pK for this experiment before running.
- **Doublet detection (scDblFinder)** · [doublets-scdblfinder](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/doublets-scdblfinder.R) · [Reference](https://bioconductor.org/packages/release/bioc/vignettes/scDblFinder/inst/doc/scDblFinder.html)
  Scores each cell with scDblFinder and records scDblFinder.class and scDblFinder.score. Cells are annotated, not removed; remove doublets with Subset cells.
- **Denoise CITE-seq proteins with dsb** · [normalize-adt](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/normalize-adt.R) · [Reference](https://github.com/cran/dsb/blob/c69aafaa537361762969aae8793dec9ffdaaa987/vignettes/no_empty_drops.Rmd)
  Estimate protein background and cell-level technical effects in one filtered capture without empty droplets.
- **Pooling normalization (scran)** · [normalize-scran](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/normalize-scran.R) · [Reference](https://github.com/bioc/scran/blob/e2abe9b8dc12a5c87bdaff8ecb17bd182f639fc9/vignettes/scran.Rmd)
  Estimate cell-specific size factors by pooling within preliminary clusters. Save log2-normalized values in a separate scran assay and retain raw RNA.
- **Nuclear fraction and DropletQC damage flags** · [qc-dropletqc](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/qc-dropletqc.R) · [Reference](https://github.com/powellgenomicslab/DropletQC/blob/5d7dadca4dbc2aa471ea6540792469e85f1281e5/R/identify_damaged_cells.R)
  Measure nuclear fraction from matched splicing assays. Optionally model low-depth, high-fraction subpopulations in whole cells.
- **EmptyDrops barcode calling** · [qc-emptydrops](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/qc-emptydrops.R) · [Reference](https://github.com/bioc/DropletUtils/blob/6ef5eaaeb94aa2cf45e116852a9c315139e2a869/R/emptyDrops.R)
  Identify nonempty droplets from one unfiltered raw RNA capture using a Monte Carlo ambient RNA test.
- **Probabilistic mitochondrial QC with miQC** · [qc-miqc](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/qc-miqc.R) · [Reference](https://github.com/bioc/miQC/blob/3ec54291a784a9d26267eceac314ba81ffe86e79/vignettes/miQC.Rmd)
  Flag potentially compromised cells using a two-component regression of mitochondrial percentage on detected genes in each capture.
- **Capture-specific QC with scuttle** · [qc-scuttle](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/qc-scuttle.R) · [Reference](https://github.com/bioc/scuttle/blob/2796dbd1727f965381c7b4cbaf480ec4dc567b8c/R/isOutlier.R)
  Flag low depth, low gene detection and optional high mitochondrial fraction using median absolute deviations within captures.
- **Subset cells by metadata** · [subset-cells](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/subset-cells.R) · [Reference](https://satijalab.org/seurat/articles/pbmc3k_tutorial)
  Keeps or removes cells whose value in one metadata column is in a list, for example removing doublets, dropping a low-quality cluster, or selecting one lineage before re-clustering.
- **Variable gene selection (scran)** · [variance-scran](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/variance-scran.R) · [Reference](https://github.com/bioc/scran/blob/e2abe9b8dc12a5c87bdaff8ecb17bd182f639fc9/vignettes/scran.Rmd)
  Decompose log-expression variance after pooling normalization. Optionally block by donor and record selected features in the scran assay.

## Integration and clustering (7)

- **Bootstrap cluster stability (bluster)** · [cluster-stability](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/cluster-stability.R) · [Reference](https://github.com/bioc/bluster/blob/b47a2df6c8993c280830578fc0bb5d712d8e7f7b/vignettes/diagnostics.Rmd)
  Compare a range of k-means partitions on a saved embedding. Report bootstrap adjusted Rand index, silhouette widths and local purity. Leaves the current clusters unchanged.
- **Cell identity and batch silhouettes** · [integration-asw](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/integration-asw.R) · [Reference](https://github.com/theislab/scib/blob/cd67913396b4c0430710b3d90f1d1841f5fa4468/scib/metrics/silhouette.py)
  Measure biological label separation and within-label batch mixing separately on the same saved embedding.
- **Mutual nearest neighbor integration** · [integration-fastmnn](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/integration-fastmnn.R) · [Reference](https://github.com/bioc/batchelor/blob/8a9df0dc7b5f0579adfd4ab1d1a529fac93f0a69/vignettes/correction.Rmd.Rmd)
  Align shared cell populations across technical batches and inspect merge diagnostics while preserving RNA counts.
- **Within-population batch mixing with kBET** · [integration-kbet](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/integration-kbet.R) · [Reference](https://github.com/theislab/kBET/blob/afc5f431bcbefd73267acc066a0f2e4eaa10a355/R/kBET.R)
  Check whether local neighborhoods in a saved embedding reflect batch proportions within each shared cell population.
- **Local batch and cell-type diversity** · [integration-lisi](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/integration-lisi.R) · [Reference](https://github.com/immunogenomics/LISI/blob/a917556310d8d2c66833dcc35aa3d0f4d1b6e0f4/R/utils.R)
  Measure local batch mixing and cell-type separation on a saved embedding using the local inverse Simpson index.
- **RNA and protein weighted nearest neighbors** · [multimodal-wnn](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/multimodal-wnn.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/weighted_nearest_neighbor_analysis.Rmd)
  Cluster paired transcript and antibody measurements in one CITE-seq capture and inspect modality weights for each cell.
- **Re-cluster with optional batch integration (Seurat v5)** · [recluster-integrate](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/recluster-integrate.R) · [Reference](https://satijalab.org/seurat/articles/seurat5_integration)
  Normalizes, finds variable features, runs PCA, optionally integrates batches (CCA, RPCA or Harmony via IntegrateLayers), then clusters and computes a UMAP.

## Annotation and reference mapping (6)

- **Reference cell-type annotation (SingleR)** · [annotate-singler](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/annotate-singler.R) · [Reference](https://bioconductor.org/books/release/SingleRBook/)
  Labels cells or clusters by correlation to a celldex reference (Human Primary Cell Atlas, Blueprint/ENCODE, Monaco, DICE, mouse RNA-seq, ImmGen) with SingleR.
- **Name clusters (manual annotation)** · [label-clusters](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/label-clusters.R) · [Reference](https://satijalab.org/seurat/articles/pbmc3k_tutorial)
  Writes cell-type names from a cluster=label mapping you provide into a metadata column and the active identities.
- **Cross-study population replicability** · [replication-metaneighbor](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/replication-metaneighbor.R) · [Reference](https://github.com/bioc/MetaNeighbor/blob/294c0f5571a3bf4444cb0cb23358ee81d2c45535/vignettes/MetaNeighbor.Rmd)
  Compare two independently labeled datasets by reciprocal neighbor voting on shared variable genes.
- **Predict held-out gene expression with Seurat** · [transfer-expression](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/transfer-expression.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/R/integration.R)
  Project one reference gene onto single-cell queries through shared-gene anchors. Export estimates separately from measured counts.
- **Seurat reference label transfer** · [transfer-labels](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/transfer-labels.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/integration_mapping.Rmd)
  Classify query cells from labeled reference cells in one saved RNA object. Set role values to reference and query. Query labels are ignored.
- **Reference annotation with scmap-cluster** · [transfer-scmap](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/transfer-scmap.R) · [Reference](https://github.com/bioc/scmap/blob/8fee1fcd119b066e3d9322f633b5d686b90cca47/vignettes/scmap.Rmd)
  Project query cells onto reference cell-type medians using consensus between cosine, Pearson and Spearman similarity.

## Expression and donor effects (14)

- **Sample-level expression designs (DESeq2)** · [design-deseq2](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/design-deseq2.R) · [Reference](https://github.com/bioc/DESeq2/blob/d90821a3153a27b2a6b727df7188ea7a5b8929fd/vignettes/DESeq2.Rmd)
  Start with one preselected population. Sum raw RNA by sample for an independent comparison, paired contrast, continuous slope or two-by-two interaction.
- **Donor-aware hurdle testing with MAST** · [differential-mast](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/differential-mast.R) · [Reference](https://github.com/bioc/MAST/blob/be3599932da0acecaf88391350f55cc354c1dccd/vignettes/MAST-Intro.Rmd.Rmd)
  Separate detection and positive expression changes for a prespecified RNA panel in one cell population across independent donors.
- **Repeated specimens with dream** · [donor-dream](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/donor-dream.R) · [Reference](https://github.com/bioc/variancePartition/blob/c06d832b214f9a753c44565d40844e8c23d7a0d6/vignettes/dream.Rmd)
  Compare two donor groups within a population using gene-specific random donor intercepts and optional region adjustment.
- **Donor influence with DESeq2 Cook’s distances** · [donor-influence](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/donor-influence.R) · [Reference](https://github.com/bioc/DESeq2/blob/d90821a3153a27b2a6b727df7188ea7a5b8929fd/vignettes/DESeq2.Rmd#L1907-L1959)
  Inspect gene-specific influence and design leverage for independent donor pseudobulks with a group or numeric exposure.
- **NEBULA mixed model for continuous donor traits** · [donor-nebula](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/donor-nebula.R) · [Reference](https://github.com/cran/nebula/blob/47b39a4421a98648a6814766f09eeb38b1c68106/vignettes/nebula_example.Rmd)
  Test a preselected gene panel with cell counts nested within independent donors.
- **Partition donor and batch variation** · [donor-variance](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/donor-variance.R) · [Reference](https://github.com/bioc/variancePartition/blob/c06d832b214f9a753c44565d40844e8c23d7a0d6/vignettes/variancePartition.Rmd)
  Estimate the share of gene expression variation attributable to donor, batch and residual effects across repeated specimens in a selected population.
- **Repeated-measures expression (limma-voom)** · [longitudinal-voom](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/longitudinal-voom.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/dupcor.Rd)
  Estimate a common within-donor time slope from sample RNA pseudobulks for one population, optionally adjusting for categorical batch.
- **Nonlinear exposure response with edgeR** · [pseudobulk-curvature](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pseudobulk-curvature.R) · [Reference](https://github.com/bioc/edgeR/blob/af0343acbb3998d2d2bb3e3d259bbee17a2c8a7e/man/glmQLFTest.Rd)
  Test whether a natural spline improves on a log-linear exposure trend in one population across independent specimens.
- **Pseudobulk differential expression per cell type (edgeR)** · [pseudobulk-de](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pseudobulk-de.R) · [Reference](https://bioconductor.org/books/release/OSCA.multisample/multi-sample-comparisons.html)
  Sums counts per sample within each cell type and tests a test condition against a reference with edgeR quasi-likelihood, optionally paired by donor.
- **Multi-group pseudobulk likelihood ratio test** · [pseudobulk-lrt](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pseudobulk-lrt.R) · [Reference](https://github.com/bioc/DESeq2/blob/d90821a3153a27b2a6b727df7188ea7a5b8929fd/vignettes/DESeq2.Rmd#L1642-L1678)
  Test for any expression change across three or more groups with independent samples or complete donor blocks.
- **Donor quality weights with limma-voom** · [pseudobulk-quality-weights](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pseudobulk-quality-weights.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/voomWithQualityWeights.Rd)
  Estimate donor and observation precision for independent pseudobulks and test adjusted expression changes.
- **Compare continuous donor trends with edgeR** · [pseudobulk-slopes](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pseudobulk-slopes.R) · [Reference](https://github.com/bioc/edgeR/blob/af0343acbb3998d2d2bb3e3d259bbee17a2c8a7e/man/glmQLFTest.Rd)
  Test whether a continuous trait has different expression slopes in two independent groups after optional batch and numeric adjustment.
- **Adjusted pseudobulk effect thresholds** · [pseudobulk-treat](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pseudobulk-treat.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/ebayes.Rd)
  Test whether an independent donor contrast or numeric slope exceeds a minimum absolute log2 change with optional batch and numeric adjustment.
- **Longitudinal arm-by-visit interaction** · [timecourse-interaction](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/timecourse-interaction.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/toptable.Rd)
  Test whether within-donor expression changes differ between two arms over three or more scheduled visits.

## Composition and abundance (8)

- **Neighborhood differential abundance (Milo)** · [abundance-milo](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/abundance-milo.R) · [Reference](https://github.com/bioc/miloR/blob/374663b47d157d474a89da0bf6c6883e263aaaf2/vignettes/milo_demo.Rmd)
  Test overlapping expression neighborhoods between two independent groups with at least three biological samples each. Positive logFC indicates enrichment in the test group.
- **Differential cell-type abundance (propeller)** · [abundance-propeller](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/abundance-propeller.R) · [Reference](https://bioconductor.org/packages/release/bioc/vignettes/speckle/inst/doc/speckle.html)
  Tests whether cell-type or cluster proportions differ between conditions with speckle's propeller, using biological samples as replicates.
- **Cell-type proportion trends** · [abundance-trend](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/abundance-trend.R) · [Reference](https://github.com/phipsonlab/speckle/blob/3fe9cf41f9c713ad1770510df6db0e1625c3fa09/vignettes/speckle.Rmd#L444-L488)
  Test linear trends in cell-type proportions across independent specimens along a numeric predictor, with optional categorical adjustment.
- **Precision-weighted composition with crumblr** · [composition-crumblr](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/composition-crumblr.R) · [Reference](https://github.com/bioc/crumblr/blob/7537bb36fa9e8caa25c5cf593ccc5e0a2248578f/vignettes/crumblr.Rmd)
  Test changes in cell-type counts relative to the geometric mean of all populations with independent donors or complete donor pairs.
- **Dirichlet-multinomial composition test** · [composition-dm](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/composition-dm.R) · [Reference](https://github.com/cran/MGLM/blob/2d3d14956f2e0beaa6f5d403b20d42723adb1254/vignettes/mglm_vignette.rmd)
  Test whether two independent groups differ in their joint cell-type count distribution, including dispersion.
- **Overall cell composition with PERMANOVA** · [composition-permanova](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/composition-permanova.R) · [Reference](https://github.com/vegandevs/vegan/blob/29d863aa0995c0d563dabffd55a72d1dffe5044d/man/adonis.Rd)
  Compare whole cell-type profiles by Bray-Curtis dissimilarity across independent groups or matched pairs.
- **Paired cell-type proportions (limma)** · [paired-abundance](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/paired-abundance.R) · [Reference](https://github.com/phipsonlab/speckle/blob/3fe9cf41f9c713ad1770510df6db0e1625c3fa09/vignettes/speckle.Rmd#L386-L467)
  Compare two conditions within donor using one sample per donor and condition. Reports test minus reference in percentage points and tests arcsine square-root proportions. Use annotated cells or nuclei only.
- **Population diversity by sample** · [sample-diversity](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/sample-diversity.R) · [Reference](https://github.com/vegandevs/vegan/blob/29d863aa0995c0d563dabffd55a72d1dffe5044d/man/diversity.Rd)
  Summarize richness, evenness and dominance for cell types or harmonized niches in each sample. Descriptive only.

## Pathways and signatures (11)

- **Cell-cycle scoring and regression (Seurat)** · [cell-cycle](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/cell-cycle.R) · [Reference](https://satijalab.org/seurat/articles/cell_cycle_vignette)
  Scores S and G2M phase with Seurat's cc.genes.updated.2019 lists (CellCycleScoring) and optionally regresses the scores out before re-clustering.
- **Characterize groups against gene-set collections (fgsea + MSigDB)** · [characterize-groups](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/characterize-groups.R) · [Reference](https://bioconductor.org/packages/release/bioc/vignettes/fgsea/inst/doc/fgsea-tutorial.html)
  For every group, and optionally for a condition contrast within every group, ranks genes and runs preranked GSEA against full MSigDB collections (Hallmark, GO biological process, Reactome, KEGG, immunologic). Writes a signals table of the strongest genes and pathways that the analysis ledger audit checks for interpretation.
- **Gene signature scores (AddModuleScore)** · [module-score](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/module-score.R) · [Reference](https://satijalab.org/seurat/reference/addmodulescore)
  Scores each cell for one or more gene signatures with Seurat's AddModuleScore (Tirosh et al. 2016) and summarizes mean scores per group.
- **Competitive gene set testing with CAMERA** · [pathway-camera](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pathway-camera.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/camera.Rd)
  Test whether a gene set changes more strongly than background genes in independent or paired donor pseudobulks.
- **Directional and mixed gene set responses** · [pathway-fry](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pathway-fry.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/roast.Rd)
  Test for changes within a pathway, including opposing responses among its members, using FRY on independent or paired pseudobulks.
- **GO over-representation in human pseudobulks** · [pathway-go-ora](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/pathway-go-ora.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/goana.Rd)
  Test enrichment among upregulated or downregulated human genes in a single selected cell population.
- **Transcription factor activity (DoRothEA)** · [sample-dorothea](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/sample-dorothea.R) · [Reference](https://github.com/bioc/decoupleR/blob/ff3aa1d8dac686c11b8611a840a2b5cf30df6902/vignettes/tf_bk.Rmd)
  Use signed human or mouse regulons and decoupleR univariate models on centered sample expression from one population.
- **Sample pathway scores (GSVA or ssGSEA)** · [sample-gsva](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/sample-gsva.R) · [Reference](https://github.com/bioc/GSVA/blob/56c55e323a81754c467f95c012438aff2d3b0a85/vignettes/GSVA.Rmd)
  Score supplied gene sets across sample pseudobulks from one preselected population. Compare scores within this run.
- **Pathway footprint activity (PROGENy)** · [sample-progeny](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/sample-progeny.R) · [Reference](https://github.com/bioc/progeny/blob/d29d8132f0ae18c830130a4587a170ea482d3974/vignettes/progeny.Rmd)
  Score human or mouse pathway response footprints across samples from one preselected population. Report standardized activity and model coverage.
- **Signature recovery (AUCell)** · [score-aucell](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/score-aucell.R) · [Reference](https://github.com/bioc/AUCell/blob/a57f250c342d048ce388ef5c2c082ad6a354115a/vignettes/AUCell.Rmd)
  Measure enrichment near the top of each cell’s ranked genes. Returns continuous AUC metadata, without automatic thresholds.
- **Rank-based signatures (UCell)** · [score-ucell](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/score-ucell.R) · [Reference](https://github.com/bioc/UCell/blob/4d114560bbd24031448e1984b110267be513df36/vignettes/UCell_vignette_basic.Rmd)
  Score unsigned gene sets from RNA counts within each cell or nucleus. Saves one metadata column per signature and reports missing genes.

## Gene networks and expression programs (4)

- **cisTarget motif pruning** · [network-cistarget](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/network-cistarget.R) · [Reference](https://github.com/bioc/SeuratObject/blob/20d91a8eceeffca65179578c181990cb82ef3ac6/vignettes/RcisTarget_MainTutorial.Rmd)
  Test one predeclared module for motif enrichment and retain targets supported by directly annotated motifs.
- **GENIE3 candidate gene networks** · [network-genie3](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/network-genie3.R) · [Reference](https://github.com/bioc/GENIE3/blob/620284f6cffd8a5958e68c08977793fb50172c56/vignettes/GENIE3.Rmd)
  Rank candidate regulator associations for specified targets in one specimen using random forests.
- **Donor co-expression modules with WGCNA** · [network-wgcna](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/network-wgcna.R) · [Reference](https://github.com/cran/WGCNA/blob/61a2a7d38d88316d34bc75249cf1849cae33ab2e/man/blockwiseModules.Rd)
  Detect signed gene modules and summarize expression by independent donor within one preselected population.
- **Nonnegative expression programs** · [programs-nmf](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/programs-nmf.R) · [Reference](https://github.com/cran/RcppML/blob/10d0c0f9a7706a18036186d50b21b7600b6e08a3/R/nmf.R)
  Estimate overlapping cell programs and their gene loadings in one specimen.

## Trajectory and velocity (6)

- **Diffusion map (destiny)** · [diffusion-map](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/diffusion-map.R) · [Reference](https://github.com/bioc/destiny/blob/9280aaa7cf422a4fa13bef4822055ed783a2d25a/vignettes/Diffusion-Maps.Rmd)
  Compute a diffusion embedding and eigenvalue spectrum from existing PCA or integrated components. The saved reduction is named diffusion.
- **Expression differences between two lineages** · [trajectory-branches](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/trajectory-branches.R) · [Reference](https://github.com/bioc/tradeSeq/blob/7eea99e915958402e5e9f71b3015d43fe52e20e8/vignettes/tradeSeq.Rmd#L170-L187)
  Compare complete gene expression curves between two Slingshot lineages with tradeSeq patternTest.
- **Partition connectivity with PAGA** · [trajectory-paga](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/trajectory-paga.R) · [Reference](https://github.com/scverse/scanpy/blob/cf8b46dea735c35a629abfaa2e1bab9047281e34/src/scanpy/tools/_paga.py#L177-L211)
  Estimate connectivity between annotated clusters and recover a spanning forest without specifying roots or forcing disconnected states together.
- **Trajectory and pseudotime (slingshot)** · [trajectory-slingshot](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/trajectory-slingshot.R) · [Reference](https://bioconductor.org/packages/release/bioc/vignettes/slingshot/inst/doc/vignette.html)
  Fits lineages through clusters on a PCA or integrated embedding with slingshot and stores per-lineage pseudotime and curve weights.
- **Pseudotime association (tradeSeq)** · [trajectory-tradeseq](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/trajectory-tradeseq.R) · [Reference](https://github.com/bioc/tradeSeq/blob/7eea99e915958402e5e9f71b3015d43fe52e20e8/vignettes/tradeSeq.Rmd)
  Test genes along one Slingshot lineage using negative binomial smoothers. Exploratory cell-level association only. Select lineage and detection filters before fitting.
- **Steady-state RNA velocity** · [velocity-kinetics](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/velocity-kinetics.R) · [Reference](https://github.com/velocyto-team/velocyto.R/blob/83e6ed92c2d9c9640122dcebf8ebbb5788165a21/R/momentum_routines.R)
  Estimate signed per-gene changes from a single capture with matched spliced and unspliced counts.

## Cell communication (10)

- **MultiNicheNet group prioritization for two populations** · [communication-multinichenet](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-multinichenet.R) · [Reference](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/prioritization.R#L119-L201)
  Prioritize ligand-receptor pairs with induced receiver targets across independent or paired donors in two conditions.
- **NATMI ligand–receptor specificity** · [communication-natmi](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-natmi.R) · [Reference](https://github.com/saezlab/liana/blob/6cab46c54234f861ea176c3de77c4b8aa45ecb3d/R/nonperm_funs.R)
  Measure expression product and cell-type specificity for one directed pair of cell types within each sample.
- **NicheNet single-ligand activity** · [communication-nichenet](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-nichenet.R) · [Reference](https://github.com/saeyslab/nichenetr/blob/66f90d5eeafef280b2b2f339b3fd70ffec1781dd/R/supporting_functions.R#L457-L602)
  Rank expressed sender ligands by prediction of a receiver gene set using offline NicheNet priors.
- **Complex-aware ligand–receptor permutation test** · [communication-permutation](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-permutation.R) · [Reference](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_ligrec.py)
  Test a sender and receiver pair against shuffled cell labels within one specimen, including multimeric receptors.
- **Differential ligand and receptor expression** · [communication-pseudobulk](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-pseudobulk.R) · [Reference](https://github.com/saezlab/liana-py/blob/148323c95f68f3598c53e623d15c8673a7f776b5/src/liana/method/df_to_lr.py)
  Map sample-level edgeR tests to secreted ligand and receptor pairs in independent or paired donors.
- **CellChat pathway centrality** · [communication-roles](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-roles.R) · [Reference](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/tutorial/CellChat-vignette.Rmd)
  Identify senders, receivers and intermediaries in directed pathway networks for one annotated specimen.
- **Spatial CellChat with a physical range** · [communication-spatial-cellchat](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-spatial-cellchat.R) · [Reference](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/tutorial/CellChat_analysis_of_spatial_transcriptomics_data.Rmd)
  Estimate directed secreted signaling networks in one tissue field using calibrated distances and annotated populations.
- **Ligand–receptor and target correlations across donors** · [communication-target-correlation](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/communication-target-correlation.R) · [Reference](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/lr_target_correlation.R#L104-L188)
  Test whether a prespecified sender ligand and receiver receptor expression product tracks receiver targets across independent donors in one condition.
- **Compare secreted signals (CellChat)** · [compare-cellchat](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/compare-cellchat.R) · [Reference](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/tutorial/Comparison_analysis_of_multiple_datasets.Rmd)
  Compare directed interaction counts and weights between two conditions with matching cell types. Pooled descriptive networks only.
- **Spatial ligand–receptor association** · [spatial-ligand-receptor](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-ligand-receptor.R) · [Reference](https://github.com/saezlab/liana-py/blob/148323c95f68f3598c53e623d15c8673a7f776b5/src/liana/method/sp/_bivariate/_global_functions.py)
  Test a prespecified gene pair for spatial association in one field using a global bivariate Moran statistic.

## Spatial neighborhoods and niches (8)

- **Donor-level niche abundance across fields** · [niche-abundance](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/niche-abundance.R) · [Reference](https://github.com/phipsonlab/speckle/blob/3fe9cf41f9c713ad1770510df6db0e1625c3fa09/vignettes/speckle.Rmd#L386-L467)
  Average niche fractions equally across fields within donor and condition, then test two independent or paired conditions. Use harmonized niche labels and comparable fields.
- **Nested field abundance with a binomial mixed model** · [niche-glmm](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/niche-glmm.R) · [Reference](https://github.com/bioc/diffcyt/blob/d8003b36f12c7319a596d9959b53941ea57737c6/R/testDA_GLMM.R)
  Compare the odds of one prespecified niche against all others, retaining field denominators and donor dependence.
- **Spatial cell-type graph centrality** · [spatial-centrality](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-centrality.R) · [Reference](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_nhood.py)
  Measure the reach and local clustering of each annotated cell type within a tissue field.
- **Spatial co-occurrence across distances** · [spatial-cooccurrence](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-cooccurrence.R) · [Reference](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_ppatterns.py)
  Measure relative label co-occurrence at cumulative radii within each field. Set the maximum radius in the coordinate units supplied.
- **Differential spatial co-localization** · [spatial-cross-l](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-cross-l.R) · [Reference](https://github.com/bioc/spicyR/blob/a906b18478d6882e253f6ae5b4355368379f243c/vignettes/spicyR.Rmd#L96-L121)
  Compare translation-corrected cross-L at a prespecified radius between conditions with fields nested within donors.
- **Spatial neighborhood enrichment** · [spatial-enrichment](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-enrichment.R) · [Reference](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_nhood.py)
  Compare directed cell-type neighbor counts to within-field label permutations. Pool edge counts across fields without linking sections.
- **Cellular niches (Seurat BuildNicheAssay)** · [spatial-niches](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-niches.R) · [Reference](https://satijalab.org/seurat/articles/seurat5_spatial_vignette_2)
  Cluster cell-type neighborhoods in one image or across prepared fields, keeping nearest-neighbor searches within field.
- **Ripley K and centered L** · [spatial-ripley](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-ripley.R) · [Reference](https://github.com/spatstat/spatstat.explore/blob/c69c8cbd905ab7a9299d4210fc5cbb6653bf44d8/man/Kest.Rd)
  Estimate translation-corrected clustering curves for segmented cell populations in one complete rectangular observation window. Enter actual acquisition bounds.

## Spatial expression, domains and mixtures (11)

- **Spatial domains (BANKSY)** · [spatial-banksy](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-banksy.R) · [Reference](https://github.com/satijalab/seurat-wrappers/blob/8728711e325f6561f4bde164e37953eb8f100e58/docs/banksy.md)
  Clusters spots or cells using their own expression and their spatial neighborhood with BANKSY (SeuratWrappers::RunBanksy), giving tissue domains or spatially informed cell types.
- **Local expression differences with Geary’s C** · [spatial-geary](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-geary.R) · [Reference](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_ppatterns.py)
  Compare neighboring expression of one measured gene to random labeling separately within each tissue field.
- **Distance to spatial anchors** · [spatial-gradient](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-gradient.R) · [Reference](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/tl/_var_by_distance.py)
  Measure distance from query centroids to the nearest anchor population within each field and summarize a numeric metadata gradient.
- **Local Moran spatial patterns** · [spatial-local-moran](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-local-moran.R) · [Reference](https://github.com/r-spatial/spdep/blob/8985a1106bedb52cae3a06e57e7ffd471c942b04/R/localmoran.R)
  Locate high and low expression neighborhoods and discordant locations for a single gene within one tissue field.
- **Gaussian mixture domains with mclust** · [spatial-mclust](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-mclust.R) · [Reference](https://github.com/JinmiaoChenLab/GraphST/blob/d62b0b7b6cd38ee285f3ac8cd67b7341a10bcc74/GraphST/utils.py#L9-L70)
  Assign a fixed number of domains and estimate classification uncertainty in an existing embedding of one section.
- **Visium mixture estimation (RCTD)** · [spatial-rctd](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-rctd.R) · [Reference](https://github.com/dmcable/spacexr/blob/6be49015228d19aa293c92d615beabe90be56a97/vignettes/visium_full_regions.Rmd)
  Estimate cell-type mixture weights for one section using distinct spatial and labeled reference assays in one saved Seurat object. Full mode supports more than two types per spot.
- **Spatial library-size normalization with SpaNorm** · [spatial-spanorm](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-spanorm.R) · [Reference](https://github.com/bioc/SpaNorm/blob/3627d0d79e8fe58885854bd7ac9b94922eaff84e/vignettes/SpaNorm.Rmd)
  Estimate spatially varying library effects in one section and retain log percentile-adjusted counts in a separate expression assay.
- **Spatial gene testing with SPARK-X** · [spatial-sparkx](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-sparkx.R) · [Reference](https://github.com/xzhoulab/SPARK/blob/a8b4bf27b804604dfda53da42992f100b8e4e727/R/sparkx.R)
  Test for spatial expression patterns within one section or field using eleven spatial kernels.
- **Spot deconvolution with SPOTlight** · [spatial-spotlight](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-spotlight.R) · [Reference](https://github.com/bioc/SPOTlight/blob/fb783eb6f77ff1eac00c5885bd6b79c5ffd1f7bd/vignettes/SPOTlight_kidney.Rmd)
  Estimate relative cell-type contributions to spatial spots using marker-seeded nonnegative matrix factorization and a labeled single-cell reference.
- **Local spatial QC with SpotSweeper statistics** · [spatial-spotsweeper](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-spotsweeper.R) · [Reference](https://github.com/bioc/SpotSweeper/blob/2a9e4a7ebccffe29682abfd49d0cc3e047d49806/R/localOutliers.R)
  Flag unusually low counts or gene detection and high mitochondrial fractions relative to nearby spots within the same field.
- **Spatially variable genes (Moran's I)** · [spatial-svg](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-svg.R) · [Reference](https://satijalab.org/seurat/articles/spatial_vignette)
  Ranks variable genes by spatial autocorrelation (Moran's I) with Seurat's FindSpatiallyVariableFeatures and plots the top genes on the tissue.

## Spatial registration (4)

- **Nonrigid coherent point drift** · [spatial-cpd](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-cpd.R) · [Reference](https://github.com/siavashk/pycpd/blob/e5ca02d2501fb4b633c1664de939c336ffa2349e/pycpd/deformable_registration.py)
  Register two already oriented tissue masks using smooth displacements without matched landmarks.
- **Rigid section alignment by iterative closest points** · [spatial-icp](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-icp.R) · [Reference](https://github.com/jbergenstrahle/STUtility/blob/9a8f421499e58b13340ee386db07b0eba923c88c/R/Rigid_transformation.R)
  Align two similarly sampled sections from their physical coordinates without landmark labels.
- **Rigid section registration by landmarks** · [spatial-register](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-register.R) · [Reference](https://github.com/raphael-group/paste/blob/5f0d58c67c7ad2b51ccdf67bad3c31df761fd9bc/src/paste/visualization.py)
  Align one moving section to a reference using matched landmarks in metadata. Check each landmark by fitting without it.
- **Deformable registration with landmark splines** · [spatial-tps](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/spatial-tps.R) · [Reference](https://github.com/scikit-image/scikit-image/blob/e8a42ba85aaf5fd9322ef9ca51bc21063b22fcae/skimage/transform/_thin_plate_splines.py)
  Align two sections by interpolating matched anatomical landmarks. Check local area changes, extrapolation and held-out prediction error.

## Visium HD (5)

- **ENACT area-weighted HD bin assignment** · [visium-hd-enact](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/visium-hd-enact.R) · [Reference](https://github.com/Sanofi-Public/enact-pipeline/blob/5cf6f2a3612589cecdfabaafd682005c5166f8f1/src/enact/assignment_methods/weight_by_area.py)
  Allocate a shared 2 µm bin to segmented cells by polygon overlap. Audit unassigned mass and return fractional estimates for selected genes.
- **Visium HD bin resolution QC** · [visium-hd-resolution](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/visium-hd-resolution.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/visiumhd_analysis_vignette.Rmd)
  Compare 8 and 16 micrometer assays for a single section. Summarize nominal area, library depth and changes in detection across resolutions.
- **Visium HD bins to segmented profiles** · [visium-hd-segments](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/visium-hd-segments.R) · [Reference](https://github.com/Teichlab/bin2cell/blob/e3b98b19bd928d2dde99e23b671441966ee40605/bin2cell/bin2cell.py)
  Requires preannotated 2 µm bins unavailable in the standard ZIP loader. Aggregate by segment with optional nearest-label expansion.
- **Visium HD sketch clustering and projection** · [visium-hd-sketch](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/visium-hd-sketch.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/visiumhd_analysis_vignette.Rmd)
  Sample bins by leverage score, cluster the sketch and project labels to every bin of one chosen resolution.
- **Watershed segmentation of registered HD nuclei** · [visium-hd-watershed](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/visium-hd-watershed.R) · [Reference](https://github.com/bioc/EBImage/blob/6f9e0ab7863da69645a0c341a7a1e4aba631132b/vignettes/EBImage-introduction.Rmd)
  Separate bright nuclei on an aligned grayscale stain and assign 2 micrometer bins by their centers.

## Xenium (6)

- **Xenium negative-control diagnostics** · [xenium-controls](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/xenium-controls.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/R/convenience.R#L258-L281)
  Summarize negative probes and negative codewords separately by field, cell and control feature.
- **Subcellular RNA dispersion** · [xenium-dispersion](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/xenium-dispersion.R) · [Reference](https://github.com/YeoLab/bento-tools/blob/7ca49cdb7070c5f25f4fdd90bc145bd9676d595e/bento/tools/_point_features.py#L481-L537)
  Compare each gene’s squared distance to the cell center against the expectation under uniform distribution within the cell polygon.
- **Negative marker co-expression purity** · [xenium-marker-purity](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/xenium-marker-purity.R) · [Reference](https://github.com/Moldia/Xenium_benchmarking/blob/50249f7d03d9cfc1453c4b81ef3b1053c4d23052/xb/calculating.py#L200-L319)
  Compare directed gene co-detection in a single-cell reference and a segmented imaging assay.
- **Xenium cell polygon morphology** · [xenium-morphology](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/xenium-morphology.R) · [Reference](https://github.com/qupath/qupath/blob/4e6bfc31904be7ee39c10d457149cb962002e1f2/qupath-core-processing/src/main/java/qupath/lib/analysis/features/ObjectMeasurements.java#L368-L387)
  Measure area, perimeter, circularity and solidity from ordered cell boundaries and flag differences from reported areas.
- **Xenium transcript and segmentation QC** · [xenium-qc](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/xenium-qc.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/spatial_vignette_2.Rmd)
  Flag low-signal cells from Xenium counts. Optionally check area consistency and calculate transcript density from segmentation metadata. Retains all cells.
- **Xenium molecule quality and assignment** · [xenium-transcripts](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/xenium-transcripts.R) · [Reference](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/R/preprocessing.R#L2574-L2576)
  Measure Q20 retention, assignment to cells and nuclear overlap from a complete section prepared with transcripts.

## Immune repertoires (3)

- **Coverage-standardized clonotype diversity** · [clonotype-coverage](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/clonotype-coverage.R) · [Reference](https://github.com/cran/iNEXT/blob/4a545055d54b91bfff3f70e39ad13bb826111685/man/estimateD.Rd)
  Estimate effective clonotype counts at the same sampling completeness in each specimen.
- **Clonotype expansion and repertoire occupancy** · [clonotype-expansion](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/clonotype-expansion.R) · [Reference](https://github.com/BorchLab/scRepertoire/blob/5a19277b6439a69ada8820d704a0a3e631835aeb/R/clonalProportion.R)
  Measure the fraction of assigned cells occupied by top-ranked clonotypes within each specimen.
- **Clonotype overlap across samples** · [clonotype-overlap](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/clonotype-overlap.R) · [Reference](https://github.com/BorchLab/scRepertoire/blob/5a19277b6439a69ada8820d704a0a3e631835aeb/R/clonalOverlap.R)
  Compare existing harmonized TCR or BCR clonotype assignments across samples using Jaccard and Morisita–Horn similarity.

## Chromosome and copy-number signals (2)

- **Reference-centered chromosomal expression** · [chromosome-expression](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/chromosome-expression.R) · [Reference](https://github.com/broadinstitute/infercnv/blob/1def6c930335d00ddf251474abb0a31a1c74b0da/R/inferCNV_ops.R#L2679-L2698)
  Screen one human specimen for broad chromosome-scale RNA shifts relative to a matched reference population. No DNA copy-number calls.
- **Chromosomal expression segments with DNAcopy** · [expression-cbs](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/expression-cbs.R) · [Reference](https://github.com/bioc/DNAcopy/blob/174ee6180959d73ddcdd2eaf91cd656dacf96383/R/segment.R)
  Find change points in autosomal RNA ratios between two pooled populations from one human specimen.

## Plots and sample exploration (2)

- **Expression figures (dot, violin, feature, UMAP)** · [gene-figures](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/gene-figures.R) · [Reference](https://satijalab.org/seurat/articles/visualization_vignette)
  Draws the standard Seurat expression figures for a gene list: DotPlot with its data table, VlnPlot, FeaturePlot and a labeled UMAP. Display only.
- **Pseudobulk sample distances** · [sample-mds](https://github.com/IsaacJYPan/scrna-seq/blob/2baa0e09d6cd544075e5f9b36188290d7a805b89/trusted-methods/methods/sample-mds.R) · [Reference](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/R/plotMDS.R)
  Inspect sample separation and potential outliers within one population using leading log fold change distances.
