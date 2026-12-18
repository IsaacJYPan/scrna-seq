# Method coverage and verification

Use the [release inventory](workflow-releases.md) to check what is already runnable and the [study design review](study-designs.md) to match assays to questions. The inventory includes nine built-ins, including standard figures and the study workbench. Its spatial release covers Visium and Visium HD. Check existing input support before proposing further import work.

## Batch 1 · scRNA-seq and snRNA-seq

Build with `npm run trusted-workflows:build`. Import the matching file from `trusted-methods/dist` under **Pipelines → Import workflow**. The isolated R image needs the trusted package layer enabled with `INSTALL_TRUSTED_METHOD_PACKAGES=true`. Existing deployments need a rebuild. Agent releases still require project approval. The [catalog](../trusted-methods/catalog.json) pins each reviewed vignette to a source revision and records differences.

### Rank-based signatures · score-ucell

[Andreatta and Carmona, 2021](https://doi.org/10.1016/j.csbj.2021.06.043) describe a within-cell rank statistic. Seurat AddModuleScore uses matched control genes and can change when the dataset composition changes. Choose UCell when comparing the same signature across subsets with a common feature universe and rank cutoff.

Select raw RNA counts and enter unsigned sets such as `Tcell:CD3E,CD3D,CD2;Bcell:CD79A,MS4A1,CD79B`. Inspect coverage before using the saved Tcell_UCell and Bcell_UCell metadata columns. Missing genes are dropped. Scores from different panels can be incomparable. Scores are descriptive and do not test conditions.

### Neighborhood abundance · abundance-milo

[Differential abundance on nearest-neighbor graphs](https://doi.org/10.1038/s41587-021-01033-z) tests overlapping transcriptional neighborhoods. Propeller instead tests predefined populations. Use an existing PCA or integrated embedding and independent biological sample IDs. Set reference and test labels explicitly. At least three samples per arm is a local minimum. Technical captures and repeated donors cannot serve as independent samples. Check batch balance before fitting.

The table gives a representative cell ID, neighborhood size, log fold change and weighted SpatialFDR. Positive logFC indicates enrichment in the test group. SpatialFDR reflects graph overlap in expression space. It does not measure physical proximity. Overlapping rows cannot be summed to estimate affected cells.

### Pseudotime association · trajectory-tradeseq

[Van den Berge et al., 2020](https://doi.org/10.1038/s41467-020-14766-3) fit smooth expression trends. First run Slingshot with a biologically justified root. Select one lineage by number, inspect its support and specify the minimum weight before testing. The method retains finite pseudotimes above or at the weight threshold and assigns retained cells fully to that lineage. It needs 30 cells and enough distinct times for the selected knots.

The detection filter and gene cap define the tested family. The default fits up to 500 widely detected genes, breaking ties by assay order. Normalization uses the full count matrix. Dense fitting is limited to 200 million entries. Inspect convergence and BH-adjusted values. Failed tests remain in the adjustment family. Association can reflect branching, batch or donor structure. Use replicate-aware methods for condition effects.

## Evidence and handoff

- Prior addition · paired-abundance. Two matched samples per donor. Run `npm run test:r-paired-abundance`.
- Batch 1 · Run `npm run test:r-trusted-batch` with SeuratObject, UCell 2.14.0, miloR 2.6.0 and tradeSeq 1.24.0. Synthetic Seurat inputs exercise rank scores, a directional shift in eight independent samples, gene association along a known trajectory, and invalid inputs. Lineage metadata is simulated. These tests do not establish published-cohort reproduction or deployed sandbox compatibility.
Run `npm run test:r-trusted-numerics` from a checkout with R and the trusted dependencies installed. Each fixture runs in a fresh process. A missing package fails the suite. Package versions are recorded below where they differ from the target Bioconductor release. The remaining pre-existing methods do not all have numerical fixtures. The production image and end-to-end project approvals need separate validation.

## Coverage checkpoints

| Scope | Evidence and status |
| --- | --- |
| Through network-cistarget | 171 checks in 13 suites passed with temporary PostgreSQL. A prior run detected a source edit during approval. The rerun held workflow sources fixed. |
| Through communication-roles | 171 checks passed across 13 Vitest suites with temporary PostgreSQL, covering trust, approval, release, inspection, Parquet preparation and workers. |
| Initial manual batch | Milo, UCell and tradeSeq passed the joint numerical fixture. Counted once. |
| Through network-genie3 | All 35 numerical fixtures passed in a single rerun. This includes the authors’ RCTD Visium example and the feature-barcode HDF5 reader test. |
| Through spatial-cross-l | All 93 tests across approval, trust, release and single- and multi-sample worker suites passed with a 30-second test timeout. The default five-second limit previously timed out on bulk approval. |
| Through integration-fastmnn | All 94 approval, trust, worker, inspection and release tests passed with temporary PostgreSQL and a 30-second test timeout. |
| Through timecourse-interaction | All 94 tests passed with temporary PostgreSQL, including catalog approval and both Seurat worker suites. |
| Numerical rerun through timecourse-interaction | All 57 R fixture scripts passed in one run, including RCTD, the manual batch, and trajectories. Later changes are tested separately. |
| Through communication-permutation | All 94 approval, worker, inspection, trust and release tests passed against temporary PostgreSQL. |
| Through xenium-transcripts | All 94 approval, worker, inspection, trust and release tests passed against temporary PostgreSQL with a 30-second timeout. |
| Through communication-multinichenet | All 94 approval, worker, inspection, trust and release tests passed with PostgreSQL and a 30-second timeout. |
| Through SPOTlight and polygon parts | 107 methods and six combinations built. All 170 tests in 13 PostgreSQL, worker, runtime, input and release suites passed. |
| Through spatial-niches 1.1.0 | 106 methods and six combinations built. All 169 tests in 13 suites passed with PostgreSQL. All 15 new or changed R fixtures passed in a separate rerun. |
| Through spatial-tps and registration inputs | All 169 tests across 13 PostgreSQL, worker, trust, runtime, input and release suites passed. Built 104 methods and six combinations. |
| Through visium-hd-enact | 101 methods and six combined packages built. All 157 tests in 11 suites passed with PostgreSQL. |
| Through transfer-expression and MultiNicheNet 2.0.0 | All 157 checks in 11 suites passed with local PostgreSQL, including worker, approval, release, runtime, trust, output inspection and Parquet fixtures. |
| Through donor-influence | At 90 entries all 94 approval, worker, inspection, trust and release tests passed with PostgreSQL and a 30-second timeout. |
| Numerical rerun at 94 methods | All 94 numerical fixtures selected at launch passed together, including the original batch. Later additions were checked individually. |
| Numerical rerun through pseudobulk-quality-weights | All 83 R scripts selected at launch passed, including study metadata, reduced MultiNicheNet and the original manual batch. Subsequent fixtures were tested separately. |
| Numerical rerun through communication-permutation | All 69 R fixtures passed together. Subsequent fixtures were run individually. |
| Other numerical checks | LISI, SPARK-X, rigid registration, Xenium controls, cross-L and HD segment aggregation passed individual numerical fixtures. The HD segment fixture also exercises SPARK-X. |
| Runtime boundary | Numerical tests used local R and the indicated package versions. No production image or approved project execution is implied. Packages and built-in approvals must be refreshed after code changes. |

### Input limitations to address

- The standard spatial ZIP selects one HD bin size of at least 8 µm. Independently filtered paired resolutions, supplied 2 µm masks and separate references require prepared objects. A matched-area 16 µm comparison can be derived from one 8 µm capture. RCTD and landmark registration also require additional metadata or assays. Treat their numerical checks separately from standard upload support.
- Xenium cell feature HDF5 control panels work for assigned counts. Single-section centroid and area import is available through the preparation script. Q20 and nuclear overlap summaries are available for matched CSV files. Simple and disjoint multi-part polygons are supported. Selected assigned Q20 positions are supported. Full segmentation masks remain open.
- The authors’ [NicheNet resources](https://doi.org/10.5281/zenodo.7074290) returned HTTP 403 from this workspace. NATMI estimates specificity and CellChat compares inferred networks. Neither substitutes for ligand-to-target activity or MultiNicheNet donor modeling.
- [CopyKAT](https://github.com/navinlabcode/copykat/blob/01924c0999bb660064da8d3e1561615ac6efb76f/R/copykat.R) writes multiple files directly. Review return-value-only alternatives and reference gene-order requirements before packaging. RNA velocity now accepts matched spliced and unspliced feature types in one capture.

### Open work

- [NicheNet](https://doi.org/10.1038/s41592-019-0667-5) and [MultiNicheNet](https://github.com/saeyslab/multinichenetr) need offline species-specific resources. Single-ligand NicheNet accepts local priors. Two-population MultiNicheNet group ranking includes expression specificity. Specimen profiles are available. Full-resource validation and broader population panels remain open. The comparison workflow below covers descriptive CellChat.
- Raw whole-slide HD bin upload and whole-slide image segmentation, full-resolution deformable image registration, direct two-input reference jobs and more general covariate models remain open. Verify input contracts before extending these workflows.
- Reassess RNA velocity, CNV, raw repertoire import and motif-pruned regulatory networks against literature and available data types before declaring coverage complete.

## Continued verification

### compare-cellchat · verified on synthetic RNA data

[CellChat comparison tutorial](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/tutorial/Comparison_analysis_of_multiple_datasets.Rmd). Select two conditions with the same annotated populations, human or mouse gene symbols and raw RNA counts. This runs the secreted-signaling analysis separately in each arm, then subtracts reference from test for directed interaction counts and aggregate probabilities. A missing population is not a zero interaction. Check sample composition, depth and cell numbers before interpreting an edge. CellChat permutation thresholds are within-network filters. The comparison pools donors and cannot establish a condition effect.

Test with `Rscript r-backend/tests/test_compare_cellchat.R`. The fixture removes a ligand, checks direction and contrast reversal, and rejects underfilled groups. Tested with the app's pinned CellChat 2.1.2 and presto. See communication-nichenet below for offline single-ligand scoring. See also the reduced replicated workflow below.

### design-deseq2 · verified on synthetic pseudobulks

[DESeq2 vignette](https://github.com/bioc/DESeq2/blob/d90821a3153a27b2a6b727df7188ea7a5b8929fd/vignettes/DESeq2.Rmd). Subset to one population first. All retained cells enter their sample total. This differs from the existing edgeR method that loops over annotated populations. Set unique sample IDs. Technical replicates should share the same biological sample ID.

- Independent and paired contrasts report test versus reference. Paired designs require one sample per donor per arm.
- A continuous predictor is centered and the slope is per original unit. Use independent samples. Do not encode unordered categories as numbers.
- A two-by-two independent design tests the difference in exposure log2 fold changes between the test and reference strata. This is an interaction, not a comparison of two p-values.

No additional batch adjustment is fitted. Check confounding before use. DESeq2 can leave adjusted values missing after independent filtering. The fixture in `r-backend/tests/test_design_deseq2.R` checks all four effects and rejects conflicting sample labels and incomplete pairs. Locally tested with DESeq2 1.46.0. The runtime targets Bioconductor 3.22.

### sample-gsva · verified with GSVA 2.0.5

[GSVA vignette](https://github.com/bioc/GSVA/blob/56c55e323a81754c467f95c012438aff2d3b0a85/vignettes/GSVA.Rmd). Use one population, at least three samples, and signatures such as `Tcell:CD3E,CD3D,CD2`. Each sample is scored on TMM-normalized log CPM. GSVA estimates variation across the cohort, while ssGSEA ranks genes within samples and scales the resulting scores across the run. Neither option performs a condition test. Inspect excluded genes and sample size. The three-sample floor is an input check, not evidence that the cohort is sufficiently large for stable estimation. The synthetic test in `r-backend/tests/test_sample_gsva.R` checks both algorithms and missing genes.

### sample-progeny · verified with PROGENy 1.32.0

[PROGENy](https://doi.org/10.1038/s41467-017-02391-6) uses signed weights from perturbation studies. Choose it for downstream responses to specific signaling pathways. GSVA accepts general pathway sets without these weights. Use a single population, select human or mouse symbols, inspect target overlap and compare standardized scores only within this run. Input samples can differ in sequencing depth and cell composition. The offline model is bundled with the package. The EGFR positive-target fixture checks direction, scaling and rejection of insufficient coverage in `r-backend/tests/test_sample_progeny.R`.

### sample-dorothea · verified with DoRothEA 1.22.0 and decoupleR 2.12.0

[DoRothEA](https://github.com/bioc/dorothea/blob/d467b8d0dc753fbab86151fa19d8fb4e29016f9e/vignettes/dorothea.Rmd) supplies signed targets. [decoupleR](https://github.com/bioc/decoupleR/blob/ff3aa1d8dac686c11b8611a840a2b5cf30df6902/vignettes/tf_bk.Rmd) fits a univariate model per regulator and sample. Its activity statistic measures agreement with the signed targets after centering each gene across the cohort. It is not a between-group test or a direct measurement of TF abundance. Use a single population and inspect target overlap. The MYC fixture in `r-backend/tests/test_sample_dorothea.R` checks direction and insufficient coverage.

### score-aucell · verified with AUCell 1.32.0

[AUCell](https://github.com/bioc/AUCell/blob/a57f250c342d048ce388ef5c2c082ad6a354115a/vignettes/AUCell.Rmd) scores how quickly signature genes appear in the top ranks. UCell instead uses a rank-sum statistic. Choose an AUC fraction below the detected-gene fraction of every retained cell to avoid scoring shuffled zero counts. The stored scores are continuous. This step does not infer a new regulatory network. `r-backend/tests/test_score_aucell.R` checks enrichment, reproducibility across blocks, metadata alignment and missing genes.

### spatial-enrichment · verified with BiocNeighbors 2.0.1

[Squidpy neighborhood enrichment](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_nhood.py) adapted to R. Use one Seurat image with x/y centroids or numeric metadata coordinates with globally unique section IDs. Directed nearest-neighbor counts are pooled across fields. Permutations preserve each field's label counts and never join fields. Positive z indicates more edges than expected, with undefined z for invariant counts. The permutation null ignores gradients within fields. This is an exploratory spatial association, not a donor comparison. Visium labels describe spots or bins unless the data were segmented. The test in `r-backend/tests/test_spatial_enrichment.R` checks overlapping sections, reproducibility, duplicate centroids and agreement between metadata and a Seurat FOV.

### spatial-cooccurrence · verified with BiocNeighbors 2.0.1

[Squidpy co-occurrence](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_ppatterns.py) adapted to R. Choose a physical radius after checking x/y units. A radius in pixels is not directly comparable across images with different scales. Each field is evaluated separately. At each cumulative radius the observed ordered pair count is divided by the count expected from the pair margins. A value of one indicates independence under that baseline. Missing ratios indicate no eligible denominator. Pairs exclude self-links. Border and density effects remain. Use spatial-enrichment for a fixed number of neighbors and a permutation baseline. `r-backend/tests/test_spatial_cooccurrence.R` checks exact distances, field separation, pair counts and ratios against a hand-calculated example.

### longitudinal-voom · verified with limma 3.62.2 and edgeR 4.4.2

[limma repeated-measures example](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/dupcor.Rd). Use one population and unique biological sample IDs. Supply visit time in a common numeric unit and optionally a categorical batch. Requires at least three donors with at least two distinct visits each and three distinct times overall. Visit schedules may differ. Time is centered within each donor. The coefficient estimates a common log2 slope per time unit with a shared within-donor correlation. It cannot capture donor-specific slopes, nonlinear responses or time-dependent correlation decay. For exactly two matched conditions, use the paired DESeq2 design instead. The test in `r-backend/tests/test_longitudinal_voom.R` covers 22 visits in six donors, slopes of both signs, duplicate visits, small samples and invalid times.

### sample-diversity · verified with vegan 2.6-10

[vegan diversity examples](https://github.com/vegandevs/vegan/blob/29d863aa0995c0d563dabffd55a72d1dffe5044d/man/diversity.Rd). Use consistent annotations and comparable sampling depth. Rare types influence richness more than inverse Simpson. Exponentiated natural-log Shannon entropy gives the number of equally abundant types with the same diversity. One type has undefined evenness. Sampling and segmentation differences can shift these summaries. Use composition models for type-specific contrasts. The fixture in `r-backend/tests/test_sample_diversity.R` verifies pure and equal mixtures and missing labels.

### xenium-qc · verified on a synthetic Xenium assay

[Seurat imaging tutorial](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/spatial_vignette_2.Rmd#L202-L229). Start from a saved object with a raw Xenium assay. Enter both area columns in the same units to check impossible geometry, or leave both blank. Zero nuclear area alone is not flagged. Review the saved xqc_ metadata and per-field table before subsetting. Density is transcripts per supplied area unit. Flags do not validate actual boundaries, unassigned transcripts or negative controls. For HDF5 matrices see xenium-controls below. Geometry and molecule import remain open. The test in `r-backend/tests/test_xenium_qc.R` covers empty cells, missing area inputs, impossible geometry and overwrite protection.

### visium-hd-resolution · verified on two synthetic resolutions

[Seurat HD vignette](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/visiumhd_analysis_vignette.Rmd#L72-L85). Supply both raw count assays from one section as in the tutorial. Verify that tissue masks are comparable. Each nominal area equals bin count times squared bin width. Even equal nominal areas do not establish registration. Differences are coarse minus fine. Detection is the fraction of bins with nonzero counts. Larger bins can raise detection without changing transcript share. No cell counts, resolution-specific replicates or segmentation are inferred. For a single 8 µm spatial ZIP use pool mode as described below. `r-backend/tests/test_visium_hd_resolution.R` checks disjoint barcodes, reversed feature order, matched totals, empty bins and an invalid assay choice.

### niche-abundance · verified with limma

[Propeller](https://doi.org/10.1093/bioinformatics/btac582) adaptation for nested sampling. Use harmonized labels and nonoverlapping fields selected under the same sampling design. An integer niche label assigned separately in two sections may have unrelated meanings. Each field contributes one fraction per niche, including zeroes. Equal field weighting estimates the average sampled field within a donor. Use the existing pooled-cell methods if the estimand is a randomly selected captured cell. Each arm needs three donors, with complete pairs for matched comparisons. Fields do not increase donor replication. Interpret Visium labels as domain coverage. The fixture in `r-backend/tests/test_niche_abundance.R` verifies a 35 percentage-point effect despite tenfold differences in field size and checks paired and invalid designs.

### spatial-ripley · verified with spatstat.explore 3.3-4

[spatstat Kest](https://github.com/spatstat/spatstat.explore/blob/c69c8cbd905ab7a9299d4210fc5cbb6653bf44d8/man/Kest.Rd). Enter the measured rectangular field bounds in centroid units. The zero defaults deliberately require explicit maxima. Do not substitute the range of observed points, analyze tissue masks with holes or treat regular Visium bins as cells. Use a radius up to one quarter of the shorter side. Positive centered L indicates excess neighbors relative to a homogeneous Poisson baseline. Spatial intensity gradients can also cause this. For relationships between distinct types use spatial-cooccurrence. The test in `r-backend/tests/test_spatial_ripley.R` checks translation weighting by hand and rejects multiple fields or out-of-bounds cells.

### diffusion-map · verified with destiny 3.20.0

[destiny](https://doi.org/10.1093/bioinformatics/btv715) estimates diffusion coordinates on an existing embedding. Check the neighborhood scale, spectrum, connectivity and batch effects. Eigenvectors have arbitrary signs. Their ordering and direction do not establish developmental time. Use Slingshot for explicit lineage paths. `r-backend/tests/test_diffusion_map.R` recovers a noisy linear continuum up to sign and checks cell order, eigenvalue ordering, invalid k and overwrite protection.

### cluster-stability · verified with bluster 1.16.0

[bluster diagnostics](https://github.com/bioc/bluster/blob/b47a2df6c8993c280830578fc0bb5d712d8e7f7b/vignettes/diagnostics.Rmd). Compare k-means partitions on the same embedding. The bootstrap resamples cells with replacement and refits clustering. The median adjusted Rand index measures agreement on the sampled cells. Local purity measures same-label neighbors. Broad populations can score highly while hiding rare states, so the workflow does not automatically choose a cluster count. These scores do not assess donor replication or Seurat graph resolution. The synthetic fixture in `r-backend/tests/test_cluster_stability.R` checks isolated populations, repeatability and invalid cluster counts.

### normalize-scran · verified with scran 1.34.0 and scuttle 1.16.0

[Pooling for normalization](https://doi.org/10.1186/s13059-016-0947-7) estimates size factors from pooled counts to reduce sensitivity to sparse profiles. Use raw counts after removing empty cells. Use broad populations for pooling, or leave the column blank to run quickCluster. The new scran assay contains log2-normalized data only. Select it explicitly for downstream steps that support this scale. The default RNA assay and original embeddings are unchanged. The test in `r-backend/tests/test_normalize_scran.R` checks both grouping paths, planted depth, the normalization formula, unchanged RNA counts and invalid columns.

### variance-scran · verified with scran 1.34.0

[Variance modelling](https://github.com/bioc/scran/blob/e2abe9b8dc12a5c87bdaff8ecb17bd182f639fc9/vignettes/scran.Rmd#L78-L130) fits the mean–variance trend and ranks genes by excess variance. Run the combined scran-features workflow to normalize and select genes. Blocking by donor favors variation within donors. Leave blank when donor differences are the signal of interest. These are feature-selection statistics, not tests of treatment effects. The fixture in `r-backend/tests/test_variance_scran.R` distinguishes a donor-only shift from a within-donor signal.

### doublets-finder · verified with DoubletFinder 2.0.6 and Seurat 5.2.1

[Original workflow](https://github.com/chris-mcginnis-ucsf/DoubletFinder/blob/1b244d8f0d54b4b1cb4365639931bbb16f01e1cd/README.md). Set a physical capture ID, which can differ from donor or condition. Confirm that orig.ident really identifies captures before accepting it. Use a rate based on loading and chemistry, and pK supported by a parameter sweep. Defaults illustrate the tutorial. Run captures separately if rates differ. This method ranks artificial neighbor fractions and assigns a specified number of calls. The count is not an independent performance metric. Homotypic doublets may be missed. Unlike scDblFinder, this implementation uses a user-fixed neighborhood and quota. No cells are removed. The dense pairwise matrix limits the capture size. The two-capture test in `r-backend/tests/test_doublets_finder.R` checks expected quotas, higher average scores for simulated mixed profiles, and overwrite protection.

### transfer-labels · verified with Seurat 5.2.1

[Seurat mapping tutorial](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/integration_mapping.Rmd#L65-L102). Supply two disjoint subsets in one RNA assay with a common measured gene universe. Enter literal reference and query role values. Labels must be present in the reference. PCA and variable features are fitted on the reference only. The original metadata stays intact. transfer_label holds the original reference classes and high-scoring query assignments. transfer_score is missing for the reference. Scores are not calibrated probabilities. Missing reference populations can force inappropriate matches. Assess held-out donors before interpreting labels. SingleR offers a bundled external reference instead. Use local reference preparation for distinct files. Cross-panel calibration remains open. The test in `r-backend/tests/test_transfer_labels.R` checks interleaved reference and query cells, held-out labels, accuracy and incomplete reference rejection.

### spatial-rctd · verified with spacexr 2.2.1

[Cable et al.](https://doi.org/10.1038/s41587-021-00830-w) and [Visium tutorial](https://github.com/dmcable/spacexr/blob/6be49015228d19aa293c92d615beabe90be56a97/vignettes/visium_full_regions.Rmd). Full mode estimates relative mixture weights per retained spot. BANKSY clusters spatial domains. Supply raw counts with shared genes, distinct spot and reference IDs, one section with coordinates in metadata and labeled reference cells in a second assay. For marker-only references supply original total UMIs. Missing types can distort all weights. Avoid interpreting weights as cell counts or independent replicates. The pinned GitHub build bundles offline likelihood matrices. The numerical test recovered all 30 pure profiles, checked 10 half mixtures and rejected incomplete labels. The authors’ example retained 313 spots across 17 reference types with normalized weights. This checks execution and normalization on real data, without ground truth for that section.

### visium-hd-sketch · verified with Seurat 5.2.1

[Seurat HD tutorial](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/visiumhd_analysis_vignette.Rmd). Select one raw bin assay from one section after tissue filtering. The standard ZIP import names this assay Spatial. Leverage sampling can overrepresent unusual profiles. Use full projected bin totals for descriptive coverage. Inspect hd_score, hd_cluster and hd_sketch in metadata. Compare across sketch sizes and confirm small regions in tissue. BANKSY includes neighboring expression, while this workflow uses expression alone. Bins can mix cells. The test samples 200 of 600 bins, checks over 95% cluster purity for planted populations and rejects an oversized sketch. Whole-slide memory use remains untested.

### communication-natmi · verified with CellChat 2.1.2

[NATMI](https://doi.org/10.1038/s41467-020-18873-z) and the [LIANA implementation](https://github.com/saezlab/liana/blob/6cab46c54234f861ea176c3de77c4b8aa45ecb3d/R/nonperm_funs.R). The [independent benchmark](https://doi.org/10.1038/s41467-022-30755-0) highlights sensitivity to scoring and database choice. Select a sender and receiver. Leave sample blank only for one specimen. Product multiplies their mean log-normalized expression. Specificity divides each mean by its sum across cell types before multiplication. Keep the same types across samples. Zero denotes no detected signal when a denominator vanishes. Inspect the detection flag before ranking. Scores are descriptive and do not establish signaling. CellChat models complexes, and NicheNet needs target activity priors. This adaptation uses offline human or mouse CellChatDB secreted single-gene pairs only. Tests recover specificity 1 and 1/9 on both species, verify the product, missing signal and single-specimen mode, and reject an absent population.

### demultiplex-hto · verified with Seurat 5.2.1

[Cell Hashing](https://doi.org/10.1186/s13059-018-1603-1) and [Seurat tutorial](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/hashing_vignette.Rmd). Use a dedicated assay of raw hashtag counts for every cell from one capture. Keep a capture-specific tag-to-sample key. Review hash_class, hash_tag and hash_margin before assigning donor IDs. Weak staining or high background can misclassify cells. Same-tag doublets escape detection. RNA-based scDblFinder offers complementary information. On 800 simulated singlets, 100 cross-tag doublets and 100 negatives, the default threshold yielded 777 singlets, 123 doublets and 100 negatives. The test checks singlet tag accuracy, doublet and negative sensitivity, identity preservation and overwrite rejection.

### pseudobulk-treat · verified with limma 3.62.2 and edgeR 4.4.2

[TREAT](https://doi.org/10.1093/bioinformatics/btp053) and [limma guidance](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/ebayes.Rd). Select one cell population and one sample per independent donor. Prespecify a minimum absolute log2 change before fitting. TREAT tests the interval up to that threshold. Filtering ordinary zero-null DESeq2 results by observed fold change answers a different question. Choose test minus reference or a slope per exposure unit. Optionally adjust for one categorical batch and one numeric variable. Check balance and overlap even when the model has full rank. Use longitudinal-voom for repeated visits. In 16 simulated donors the fitted group effects were 1.98 and 0.30, and only the first passed a 0.75 threshold. The fixture checks a negative adjusted slope and rejects confounding and conflicting donor metadata.

### pathway-camera · verified with limma 3.62.2 and edgeR 4.4.2

[CAMERA](https://doi.org/10.1093/nar/gks461) and [limma manual](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/camera.Rd). Select one cell population. Supply unique sample IDs and one independent donor per sample or one complete pair per donor. Compare test against reference. The background is the other genes retained after expression filtering. The default within-set correlation of 0.01 is an assumption. Direction reflects a relative shift in gene statistics. GSVA provides descriptive scores per sample. CAMERA tests enrichment and corrects across all supplied sets. Avoid panels selected around a pathway of interest. The fixture verifies opposite shifts in six pairs, a one-set independent analysis and rejection of incomplete pairing and absent genes.

### spatial-gradient · verified with BiocNeighbors 2.0.1

[Squidpy](https://doi.org/10.1038/s41592-021-01358-2) and [var_by_distance](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/tl/_var_by_distance.py). Choose two distinct labels and a numeric metadata value such as a signature score. Each query receives the distance to its nearest anchor centroid. Keep units consistent, distinguish pixels from micrometers and avoid fields with disconnected tissue or truncated anchor regions. A field without anchors cannot estimate the distance. Co-occurrence counts pairs at multiple radii. This method measures the nearest distance and reports a within-field rank correlation. Constant values yield an undefined correlation. Summarize sections within donor before condition comparisons. The test checks exact distances, opposing gradients in overlapping coordinate frames, image coordinates, constant values, missing anchors and duplicate coordinates.

### clonotype-overlap · verified with sparse Matrix operations

[scRepertoire 2](https://doi.org/10.1371/journal.pcbi.1012760) and [clonalOverlap code](https://github.com/BorchLab/scRepertoire/blob/5a19277b6439a69ada8820d704a0a3e631835aeb/R/clonalOverlap.R). Select one immune lineage with consistent chain and clonotype definitions across libraries. Local clone numbers can create spurious matches. Check capture depth and assignment coverage. Jaccard compares the sets of observed clones. Morisita–Horn weights their frequencies. Sample diversity summarizes each group separately. Pairwise similarities sharing a donor or sample are dependent. The test checks identical, disjoint and partially shared groups, including hand-calculated similarities of 1/3 and 0.3, cell permutation, missing labels and undersized groups. Raw contig processing and clone inference remain open.

### qc-scuttle · verified with scuttle 1.16.0

[Bioconductor workflow](https://doi.org/10.12688/f1000research.9501.2) and [isOutlier](https://github.com/bioc/scuttle/blob/2796dbd1727f965381c7b4cbaf480ec4dc567b8c/R/isOutlier.R). Inspect depth and gene counts on a log2 scale within each physical capture. Use the optional MT- check only with matching gene symbols. Tune its minimum gap in percentage points for the tissue and nuclei preparation. Small MADs can yield overly sensitive calls. A uniformly poor capture may pass adaptive thresholds, so compare absolute QC across captures too. Inspect flagged populations before any removal. Earlier filtering cannot be reversed. In two simulated captures differing tenfold in depth, the test flagged both planted outliers in each. It checks a single capture without mitochondrial features, missing symbols and undersized groups.

### Single-capture feature-barcode input · verified with Seurat 5.2.1 and hdf5r

The local and HPC readers now pass the full 10x list to the shared core. For a single capture containing Gene Expression, Multiplexing Capture becomes HTO and Antibody Capture becomes ADT. Use ADT for demultiplexing only if the entire panel contains hashtags. Do not interpret protein markers as sample tags. When Seurat drops the feature name for a singleton panel, the core skips that panel with a warning. The multisample path retains RNA only because tag assignments can vary by capture. Existing saved RNA-only analyses require a new import to recover tags. The HDF5 test exercises RNA filtering, barcode alignment, protein counts and HTODemux on the saved result. It also verifies the singleton and two-capture paths. The shared core change affects approval digests. This input enhancement does not count as a separate method.

### multimodal-wnn · verified with Seurat 5.2.1

[Hao et al.](https://doi.org/10.1016/j.cell.2021.04.048) and [Seurat WNN tutorial](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/vignettes/weighted_nearest_neighbor_analysis.Rmd). Use a matched single capture with RNA plus ADT protein markers, excluding hashtags and controls. The RNA-only graph can miss protein-defined states. Inspect wnn_cluster, wnn_rna_weight and wnn_adt_weight. Weights measure local predictive utility. With shared marker structure, the synthetic test recovered all four planted states across 400 cells despite reversed protein input order. With independent RNA and protein splits the default test settings favored protein and recovered only two clusters. Increasing resolution and changing feature strength produced fragmentation. Do not assume every combination of unrelated labels should be recoverable. Inspect separate modalities, component choices and resolution. The test checks weight sums, preserved identities, missing ADT and excessive dimensions.

### qc-emptydrops · verified with DropletUtils 1.26.0

[EmptyDrops](https://doi.org/10.1186/s13059-019-1662-y) and [upstream code](https://github.com/bioc/DropletUtils/blob/6ef5eaaeb94aa2cf45e116852a9c315139e2a869/R/emptyDrops.R). Import a raw 10x barcode matrix, set minCells and minFeatures to zero, disable QC filtering and stop after QC. Verify provenance because residual low-count barcodes alone cannot establish an unfiltered input. The local guard requires 100 positive ambient barcodes with 1,000 pooled UMIs and ten test candidates. The ambient ceiling defines untested barcodes. Choose retention only with prior support from a barcode-rank curve. Review simulation-limited calls and increase iterations if warranted. Nonempty droplets can include debris and doublets. DecontX addresses contamination after barcode selection. The test called all 50 distinct profiles and five forced high-count profiles, left 50 ambient-like candidates unresolved and rejected filtered input. It also checks disabled retention.

After reviewing barcode calls, run subset-cells on emptydrops_call and keep nonempty. The chain test retained the expected 55 barcodes by ID. The selector also accepts the saved scuttle, HTODemux, DoubletFinder, WNN, transfer-labels and HD sketch results. The NATMI sender and receiver settings now accept numeric cluster labels as well as simple names.

### ambient-soupx · verified with SoupX 1.6.2

[SoupX](https://doi.org/10.1093/gigascience/giaa151) and [PBMC tutorial](https://github.com/constantAmateur/SoupX/blob/8d89492306a7e82a79a3c0588b806d5127f2003c/vignettes/pbmcTutorial.Rmd). Run directly on the complete EmptyDrops output. DecontX can work from selected cells alone. SoupX here uses low-count untested barcodes to estimate the ambient profile and clusters called cells to guide subtraction. Automatic estimation needs distinct markers. Use a fixed fraction only with independent justification. The result retains called cells, corrected RNA counts and original RawRNA. Other assays remain in the input. Recompute QC and normalization. In a 400-cell simulation with 1,500 background droplets and 10% contamination, automatic estimation gave 7.1%. Fixed 10% removed 9.98% after stochastic rounding. Both reduced off-population signal while preserving most marker counts. The fixture also checks missing droplets and automatic failure on a less specific mixture.

### network-genie3 · verified with GENIE3 1.32.0

[GENIE3](https://doi.org/10.1371/journal.pone.0012776) and [Bioconductor tutorial](https://github.com/bioc/GENIE3/blob/620284f6cffd8a5958e68c08977793fb50172c56/vignettes/GENIE3.Rmd). [SCENIC](https://doi.org/10.1038/nmeth.4463) combines co-expression, motif pruning and activity scoring. This method covers candidate co-expression only. DoRothEA uses curated regulons, and AUCell scores gene sets. Select one specimen, restrict to a relevant population and check stability in independent specimens. Correlated predictors can share importance. A top rank can arise without a true relationship. No effect sign, causality or significance follows from a weight. The fixture uses a seeded subset of 300 cells from 400 and ranks both planted associations first. It checks repeatability, self-edge removal, undetected genes and mixed specimen rejection.

### integration-lisi · verified with lisi 1.0

[Harmony paper](https://doi.org/10.1038/s41592-019-0619-0), [original implementation](https://github.com/immunogenomics/LISI/blob/a917556310d8d2c66833dcc35aa3d0f4d1b6e0f4/R/utils.R) and [integration benchmark](https://doi.org/10.1038/s41592-021-01336-8). Compare embeddings using matched cells and independently assigned biological labels. High local batch diversity can reflect useful mixing or overcorrection. Check that biological groups remain distinct and inspect rare populations and batch imbalance. The built-in cluster mixing summary does not measure local neighborhoods. This is original embedding LISI, distinct from graph LISI. A two-batch fixture yielded median iLISI 1.92 when mixed and 1 when separated. Median cLISI stayed at 1 in the mixed case. Tests reject excessive perplexity and complete confounding.

### spatial-sparkx · verified with SPARK 1.1.1

[SPARK-X](https://doi.org/10.1186/s13059-021-02404-0) combines projection, Gaussian and cosine kernel tests. The existing Moran workflow ranks expression autocorrelation for selected variable genes. SPARK-X here tests raw counts after a detection filter and controls FDR within a single field. Check spatial variation in capture efficiency, cell density and composition before interpreting results. A spatial hit does not establish a condition effect. In a 400-location grid the strongest two hits were the planted gradient and central disk. The fixture checks BY adjustment, exclusion of constant genes, agreement between image and metadata inputs and rejection of mixed fields and collinear coordinates.

### spatial-register · verified with base R linear algebra

[PASTE](https://doi.org/10.1038/s41592-022-01459-6) and its [Procrustes step](https://github.com/raphael-group/paste/blob/5f0d58c67c7ad2b51ccdf67bad3c31df761fd9bc/src/paste/visualization.py). This supervised adaptation needs two sections in one object, common coordinate units and 4 to 200 unique, spatially distributed landmark pairs. Leave all other landmark entries blank or missing. Inspect held-out errors, especially at tissue borders. Rotation and translation cannot fix local deformation. Allow mirroring only when supported by section orientation. The method adds registered_x and registered_y. It preserves the native coordinates, images and separate sampling units. No transport plan is inferred. The fixture recovers an exact rotation and translation on shuffled pairs and unmarked points, checks reflection opt-in, detects landmark perturbation and rejects duplicate labels.

### xenium-controls · verified with Seurat 5.2.1 and hdf5r

[Seurat assay mapping](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/R/convenience.R#L258-L281) and [Xenium study](https://doi.org/10.1038/s41467-023-43458-x). Import one cell_feature_matrix.h5 as 10x HDF5. Set minCells and minFeatures to zero, disable filtering and stop after QC. This keeps assigned Gene Expression counts in RNA and negative controls in ControlProbe and ControlCodeword. Use a blank field setting if no field metadata are present. Negative probes and codewords capture different possible sources of background. Compare panels with consistent chemistry. Means divide by both field cell count and panel size. The diagnostics do not estimate a false discovery rate or account for unassigned transcripts. The separate xenium-qc method now accepts this result. Geometry, boundaries, molecule coordinates and quality values require further inputs. A synthetic HDF5 test verifies all 69 control counts, per-feature normalization, one control-only cell, downstream QC and rejection of missing panels.

### spatial-cross-l · verified with spatstat Kcross

[spicyR paper](https://doi.org/10.1093/bioinformatics/btac268) and [cross-L tutorial](https://github.com/bioc/spicyR/blob/a906b18478d6882e253f6ae5b4355368379f243c/vignettes/spicyR.Rmd#L96-L121). Prespecify one pair and radius. Use unique field IDs with common measured rectangular bounds, common units and comparable sampling. The field statistic is translation-corrected cross-L minus radius. Spatial gradients or holes can bias this homogeneous reference. A positive difference indicates greater relative proximity in the test arm. Fields contribute equally within each donor and arm. The test requires exchangeable donor labels or within-pair swaps. It omits spicyR’s precision weighting and mixed model. Correct across multiple planned comparisons separately. The planted test checks 32 fields from eight paired donors, a separated reference with centered L of −5, a paired p-value of 0.0075 with 1,999 randomizations, independent groups and invalid donor reuse.

### visium-hd-segments · verified on prepared objects and locally extracted regions

[Bin2cell paper](https://doi.org/10.1093/bioinformatics/btae546) and [upstream functions](https://github.com/Teichlab/bin2cell/blob/e3b98b19bd928d2dde99e23b671441966ee40605/bin2cell/bin2cell.py). Supply one 2 µm assay with integer array positions and precomputed positive segment IDs, with zero for background. The standard spatial ZIP loader enforces an 8 µm minimum for memory reasons and cannot supply this object. Do not substitute coarser bins. Original labels are kept at radius zero. Optional Euclidean expansion leaves ties between segments unassigned. No histology inference or PCA tie breaking is performed. The new Spatial assay sums raw counts and averages array coordinates in micrometers. Retain the input for donor metadata, image alignment and mask review. A 21-bin fixture checks zero and nonzero radii, ambiguous boundaries, malformed IDs, multiple sections and conservation of 774 assigned plus 129 unassigned UMIs. A second test aggregates 1,600 bins to 400 profiles and recovers a planted gradient with SPARK-X. Whole-slide mask generation and standard end-to-end import remain open.

### pseudobulk-lrt · verified with DESeq2 1.46.0

[DESeq2 guidance](https://github.com/bioc/DESeq2/blob/d90821a3153a27b2a6b727df7188ea7a5b8929fd/vignettes/DESeq2.Rmd#L1642-L1678). Test the full categorical group term against the same model without that term. Use one independent donor per sample with optional batch, or complete visits blocked by donor. Group order does not imply a linear trend. The joint p-value gives neither a direction nor a specific pairwise difference. Report prespecified contrasts separately. The test detects a middle-visit increase in six matched donors and in independent samples with and without adjustment. It rejects missing visits and confounded batches. In a separate stress test with nearly constant background gene means the local dispersion trend extrapolated poorly and the planted gene reached the upper dispersion limit, losing power. Inspect dispersion_at_bound and the mean range before interpreting null results.

### trajectory-branches · verified with Slingshot and tradeSeq 1.24.0

[tradeSeq patternTest](https://github.com/bioc/tradeSeq/blob/7eea99e915958402e5e9f71b3015d43fe52e20e8/vignettes/tradeSeq.Rmd#L170-L187). The branch-patterns workflow starts with an embedding, a justified root and two endpoints. Refit from an original analysis to save unmasked curve times for every cell. Use the masked values for lineage membership displays. The existing association test asks whether one lineage changes over time. The joint pattern test compares two fitted curves, including intermediate differences. Check branch support and comparable progression, and inspect convergence. Inferred paths and cells do not provide independent donor replication. In a 240-cell simulation the two branch markers were excluded by an initial prevalence ranking. The method now tests the entire detection-filtered set or stops above the cap. With all 40 genes, both markers ranked first and second. Tests check actual Slingshot paths, missing curve information, invalid weights and overwrite protection.

The checked-in catalog reached its previous 60-method limit. The library loader was initially expanded to 90 methods. Existing per-method validation, digest checks, parameter limits and runtime resource controls remain in place. The boundary test rejects a 91-entry catalog.

### chromosome-expression · verified with org.Hs.eg.db 3.20.0

[Tirosh et al.](https://doi.org/10.1126/science.aad0501) and [inferCNV running means](https://github.com/broadinstitute/infercnv/blob/1def6c930335d00ddf251474abb0a31a1c74b0da/R/inferCNV_ops.R#L2679-L2698). Select one human specimen and an appropriate matched reference. Use human gene symbols. Normalize mapped library sizes, subtract reference means on a log2 scale, clip to ±3, smooth within autosomes and recenter by cell median and reference. The fixture uses 1,050 shuffled human symbols across seven autosomes. A planted doubling and halving yielded +0.966 and −0.944. The five unchanged chromosome means were within 0.01 of zero. Insufficient coverage and small groups were rejected. Expression programs and reference mismatch can mimic genomic alterations. This screen lacks CopyKAT classification, breakpoint detection and DNA validation. The deprecated CHRLOC lookup is checked at image build. A future annotation migration and target image test remain open.

### communication-pseudobulk · verified with edgeR 4.4.2 and CellChat 2.1.2

[LIANA+](https://doi.org/10.1038/s41556-024-01469-w), [DE mapping](https://github.com/saezlab/liana-py/blob/148323c95f68f3598c53e623d15c8673a7f776b5/src/liana/method/df_to_lr.py) and [MultiNicheNet sample-level guidance](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/vignettes/DE_MultiNicheNet.Rmd#L248-L260). Use a unique sample ID per donor and condition and a separate donor column. Fit TMM-normalized pseudobulks in each cell population, blocking matched donors. Map gene results to offline single-gene secreted pairs. Each FDR covers the filtered genes within one population. Repeated appearances of one ligand share the same test. No joint interaction or downstream target activity is inferred. NATMI instead scores expression specificity within samples. Six simulated pairs recovered opposing log2 changes of +2.61 and −2.42. The independent design reversed both signs when the contrast reversed. Tests reject donor reuse, incomplete pairing and absent sender populations.

### sample-mds · verified with limma 3.62.2 and edgeR 4.4.2

[limma](https://doi.org/10.1093/nar/gkv007) and [plotMDS implementation](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/R/plotMDS.R). Select one population and aggregate per biological sample. The distance is the root mean square of the largest absolute log2 CPM differences for each pair. The leading genes may differ between comparisons. Inspect sample labels and batch effects alongside the distances, since two axes approximate the full matrix. A distant sample warrants investigation before exclusion. Sample separation does not test a condition effect. The interleaved eight-sample fixture checks an independently calculated distance of 2.76846, planted group separation up to axis sign, figure construction and conflicting sample labels.

### module-score · existing workflow correction and numerical check

The Seurat matched-control fixture scored two opposing five-gene signatures across 100 cells. Both group means favored the planted group. An existing score column was previously overwritten. The method now rejects output and temporary column collisions, missing group labels, insufficient gene coverage and incomplete scores. This correction does not add a method. The database-backed and release suites passed 94 tests through communication-pseudobulk with a 30-second test timeout.

### spatial-ligand-receptor · verified with BiocNeighbors 2.0.1

[LIANA+](https://doi.org/10.1038/s41556-024-01469-w) and [global statistic](https://github.com/saezlab/liana-py/blob/148323c95f68f3598c53e623d15c8673a7f776b5/src/liana/method/sp/_bivariate/_global_functions.py). Specify one known single-gene pair and a radius in the units of the coordinates. The symmetric statistic measures association across adjacent locations. Joint shuffling preserves same-location co-expression but destroys spatial structure. Shared tissue domains can produce strong association without signaling. This test cannot determine direction or compare donors. Adjust for multiplicity across separately requested pairs. The 100-location fixture verifies 180 undirected edges, statistics ±8/9, a two-sided p-value of 0.001, matching image coordinates, and rejection of mixed sections, identical genes and an empty graph.

### velocity-kinetics · verified on synthetic HDF5

[La Manno et al.](https://doi.org/10.1038/s41586-018-0414-6) and [Bergen et al.](https://doi.org/10.1038/s41587-020-0591-3) motivate distinct steady-state and dynamical approaches. The former estimates relative changes under steady-state sampling. Slingshot orders cells by geometry. Neither establishes lineage. Dynamical fitting remains open. Supply a single 10x v3 HDF5 with Gene Expression, spliced and unspliced feature types. No loom, ordinary RNA-only or nuclear kinetics support.

velocyto.R 0.6 built locally with a literal warning format and unused Boost linkage removed. Tested actual QC import with reversed feature order, 120 cells and 100 genes. Recovered both shift signs and median slope near one. Checked pooling and rejected absent, unmatched and fractional counts. Image build pending.

### integration-fastmnn · verified on interleaved batches

[Haghverdi et al.](https://doi.org/10.1038/nbt.4091), [batchelor tutorial](https://github.com/bioc/batchelor/blob/8a9df0dc7b5f0579adfd4ab1d1a529fac93f0a69/vignettes/correction.Rmd) and [Luecken et al. integration benchmark](https://doi.org/10.1038/s41592-021-01336-8). Local mutual-neighbor correction complements Harmony's iterative clustering. Requires shared states. Check mixing and biology separately. Use uncorrected counts for differential tests.

batchelor 1.26.0 returned 332 pairs across 240 simulated cells. Batch-to-type centroid distance ratio fell from 0.61 on log counts to 0.021 on corrected coordinates. This measures the full workflow including feature selection. Cell order and counts were preserved. Single batches and confounded conditions failed. Docker image verification pending.

### cell-cycle · existing workflow verification

The [Seurat regression tutorial](https://satijalab.org/seurat/articles/cell_cycle_vignette) separates phase difference regression from removing both scores. On a synthetic 150-cell RNA object, phase scoring recovered all three planted classes while preserving identities. Both regression modes removed linear correlation with their respective regressors to within 1e-5 and regenerated PCA, UMAP and cluster assignments. A mismatched species setting failed. This adds numerical coverage only.

### abundance-trend · verified on 20 specimens

[Propeller](https://doi.org/10.1093/bioinformatics/btac582) and the [continuous variable tutorial](https://github.com/phipsonlab/speckle/blob/3fe9cf41f9c713ad1770510df6db0e1625c3fa09/vignettes/speckle.Rmd#L444-L488) support linear trends across independent specimens. Use paired abundance for matched two-state comparisons. One optional categorical adjustment is supported. A donor field checks independence when supplied. No longitudinal inference or absolute cell density.

Recovered simulated changes of +2.03 and −2.08 percentage points per unit with adjusted FDR below 0.001 on transformed data. Verified a raw slope against lm, retained a sample-level zero and tested without adjustment. Rejected repeated donors, inconsistent predictors, nonnumeric input and collinearity. Official NicheNet matrix and human network downloads remain blocked by HTTP 403.

### abundance-propeller · existing workflow verification

Verified the logit two-group and arcsine three-group paths with speckle 0.99.7 from the [author repository](https://github.com/phipsonlab/speckle/tree/3fe9cf41f9c713ad1770510df6db0e1625c3fa09). Both detected the planted shift with FDR below 0.001. Added checks for missing labels, one type, inconsistent conditions and insufficient replicates. Retained full numerical precision for FDR decisions. Rebuild and approve the new digest before use.

### pseudobulk-de · existing edgeR verification

The OSCA sample-level quasi-likelihood workflow now checks complete metadata, integer counts and unique donor-condition samples. After filtering, paired inference uses complete pairs within each cell type. A type found in just one sample is reported as skipped. FDR decisions use unrounded values.

A negative-binomial fixture with 200 genes and 400 cells recovered the planted log2 change of two in both designs (2.00 across seven complete pairs, 2.03 unpaired). All seven donors agreed in direction. Checked sample expression alignment and invalid metadata. An initial nearly constant-mean Poisson simulation triggered an edgeR locfit vertex-space error. Such degenerate inputs can still fail and no alternative smoothing model is substituted.

### pathway-fry · verified on opposing gene responses

[ROAST](https://doi.org/10.1093/bioinformatics/btq401) and the [limma FRY guidance](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/roast.Rd) motivate testing activity within a set. CAMERA asks whether the set stands out against other genes. FRY reports a directional approximation and a separate mixed test. BH adjustment covers both alternatives together.

In six paired donors, two simulated programs shifted in opposite directions. Their union had directional P = 0.31 and mixed FDR below 1e-8. Verified independent samples, joint adjustment and rejection of incomplete pairs and absent genes.

### pathway-go-ora · verified with offline human annotations

[limma](https://doi.org/10.1093/nar/gkv007) and [goana](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/goana.Rd) support thresholded enrichment. The existing GSEA workflow ranks genes. Selection and detection bias can affect over-representation ([Young et al.](https://doi.org/10.1186/gb-2010-11-2-r14)). Report the chosen direction, ontology, set-size limits and annotation releases. Mouse coverage remains open.

A paired simulation mapped 732 of 766 tested features and recovered ribosome GO:0005840 with 32 hits. Verified the equivalent hypergeometric calculation with margins swapped and BH including terms with no hits. Reversing the comparison recovered the term in the independent downregulated test. Unmapped identifiers and broken pairs failed.

### timecourse-interaction · verified on a transient response

Serial sampling can capture transient immune programs, as in [Arunachalam et al.](https://doi.org/10.1038/s41586-021-03791-x). The two-arm extension here uses [limma joint F tests](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/toptable.Rd). A donor intercept absorbs baseline differences. Compare with longitudinal-voom for a common linear trend or pseudobulk-lrt for a main group effect. Requires comparable collection times and no unmodeled arm-specific batch changes.

Twelve donors at days 0, 2 and 10 recovered the arm-specific transient log2 change of 2.15. Shared time effects and baseline arm differences were nonsignificant. Reversing arms reversed the coefficient. Missing visits, too few donors and assignment changes failed.

### spatial-niches · existing workflow verification

Seurat BuildNicheAssay separated two regions of 100 cells each using ten neighbors. Checked the neighborhood totals, original assay restoration and rejection of missing labels, excessive neighbor counts and existing niche assignments. Restrict analysis to one field, aligned in centroid order. The niche assay remains available for inspection.

### label-clusters · existing workflow verification

Verified researcher-supplied many-to-one labels, both unmatched-cluster policies and the resulting identities and counts on 60 cells. Reject existing target names, blank mappings, repeated source IDs and unknown clusters. Marker interpretation remains a human decision.

### spatial-svg · existing workflow verification

The Seurat wrapper failed on a centroid field with an Assay5 layer error and nonnumeric coordinate coercion. Selected two numeric coordinates explicitly and called ape 5.8-1 directly using Seurat's inverse-square weights. Added the explicit image dependency. Dense weights limit use to 5000 locations. Check normalized expression and field selection before drawing conclusions.

On 400 locations the planted gradient and disk ranked first and second. Verified the leading Moran statistic of 0.61088 against a centered vector and row-normalized weight matrix to 1e-8. Checked feature metadata and rejection of absent coordinates. A simulated VisiumV2 image gave identical statistics and rendered to PDF.

### gene-figures · existing workflow verification

Rendered dot, violin, feature and group plots to PDF. Two markers restricted to opposite groups gave exactly 0% and 100% detection in the expected groups. Verified deduplication, partial gene coverage and failure on absent genes or a missing UMAP. Dot scaling over very few groups can exaggerate differences. Inspect detection fractions separately.

### spatial-banksy · existing workflow verification

With Banksy 1.6.0 and the pinned SeuratWrappers source, the sparse expression path failed on unsupported complex matrix multiplication. Passing a bounded dense copy of normalized features fixed it. Recovered both planted 150-location regions with all 300 locations correctly separated and unchanged counts. Checked missing images, oversized neighborhoods and rerun protection. Review the [BANKSY license](https://github.com/prabhakarlab/Banksy/blob/main/LICENSE) before commercial use.

### ambient-decontx · existing workflow verification

celda 1.26.0 simulateContamination with three populations and 300 cells gave correlations above 0.998 between known and estimated contamination in one capture and two interleaved captures. Corrected counts reduced total absolute error against native counts. Verified both output modes preserve the raw matrix and rejected reruns and a one-population input. Clustering and embeddings should be recomputed on corrected counts before interpretation.

### recluster-integrate · existing workflow verification

Exercised the unintegrated, Harmony 2.0.5, CCA and RPCA paths on two batches of 300 cells. All yielded finite coordinates and recovered the three planted cell types without changing counts. The unintegrated path split two types by batch. Each integration returned three pure clusters on this fixture. Rejected incomplete labels and single-batch integration. This simulation does not establish preservation of rare population structure.

### annotate-singler · existing workflow verification

Ran SingleR 2.8.0 with a real serialized synthetic reference at a fixture-only directory. All 75 cells were assigned the expected broad label and all three clusters received the correct fine label. Rejected fewer than 500 overlapping genes and an existing output column. Production celldex resources were unavailable here. Their content, labels and image packaging remain unverified.

### spatial-local-moran · verified against enumerated neighborhoods

[Anselin](https://doi.org/10.1111/j.1538-4632.1995.tb00338.x), [Voyager spatial omics tutorial](https://github.com/bioc/Voyager/blob/d689ab87e12f2ea69d39e3352058afec727aa702/R/univariate.R#L191-L203) and [spdep](https://github.com/r-spatial/spdep/blob/8985a1106bedb52cae3a06e57e7ffd471c942b04/R/localmoran.R) motivate location-specific analysis alongside global Moran screening. Use spatial units consistently. The conditional normal approximation is exploratory, especially for small neighborhoods. BH covers the chosen gene within one field. No donor-level inference.

On 100 locations, computed all 4851 possible two-neighbor means for one corner. Conditional expectation and variance matched enumeration within 1e-8. Checked a discordant low location, two coherent regions, image/metadata equality, BH and rejection of disconnected, complete or mixed-field inputs.

### characterize-groups · existing workflow verification

Verified real fgsea 1.36.2 against offline msigdbr 7.5.1 Hallmark data. Recovered E2F group markers and the planted interferon response in both condition contrasts (NES 2.43 and 4.00). Confirmed the all-groups ranking and rejection of a single group. Fixed condition labels lost during table combination and marker prefiltering. Stouffer scores are descriptive when donors overlap. Use sample-level models for inference. The numerical fixture covers human Hallmark only.

### doublets-scdblfinder · existing workflow verification

scDblFinder 1.24.10 with XGBoost 3.2.1.1 recovered all 40 planted mixed profiles with one false positive across two interleaved captures. An initial positional test incorrectly assumed Seurat had reordered a subset. The fixture now builds an interleaved matrix and scores by barcode. Verified per-capture totals, preserved cell order, missing labels and rerun protection. This test covers random artificial doublets. Homotypic doublets can remain undetected.

### communication-permutation · verified with offline CellChatDB

[CellPhoneDB](https://doi.org/10.1038/s41596-020-0292-x), [Squidpy](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_ligrec.py) and the [LIANA benchmark](https://doi.org/10.1038/s41467-022-30755-0) distinguish cell-label specificity from magnitude. This adaptation uses the offline CellChatDB secreted catalog, not the CellPhoneDB database. Take the lowest subunit mean within each permuted cell type. NATMI uses single-gene products. Use communication-pseudobulk for replicated comparisons. This test assumes exchangeable cells in a single specimen. Use a true specimen column when available. Blank falls back to sample_id.

On 120 synthetic cells, TGFB1 and the two-subunit TGFBR1/TGFBR2 complex matched the hand-calculated limiting-subunit score of 7.076955. With 199 shuffles, P was 0.005 and BH 0.01 across two measured pairs. A silent ligand received P=1. Rejected a missing subunit and pooled samples, including automatic sample_id detection. Permutation count limits resolution. No target prediction or causal interpretation.

### spatial-centrality · verified on separate tissue graphs

[Squidpy](https://doi.org/10.1038/s41592-021-01358-2) and its [centrality implementation](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_nhood.py) summarize graph structure per cell type. Neighborhood enrichment tests label adjacency under permutations. Centrality describes reach, shortest distances and clustering without a test. Use comparable spatial units, sampling and density across fields. Disconnected graphs require separate regions.

Two coincident five-node fields each yielded five independent edges. Degree 1/3, closeness 1/2 and local clustering 1 matched a triangle with a two-node tail. Checked clustering at a bridge and leaf, metadata and image coordinates, disconnected graphs and duplicate positions.

### Xenium single-section geometry · input support

[Janesick et al.](https://doi.org/10.1038/s41467-023-43458-x) and the [Seurat Xenium tutorial](https://github.com/satijalab/seurat/blob/master/vignettes/spatial_vignette_2.Rmd) use spatial context for measured cells. The [local preparation script](../trusted-methods/README.md#xenium-cell-coordinates-and-areas) joins centroids and areas by barcode before upload. Only one section per capture is supported. This is a prerequisite for existing methods and does not add a method.

Verified with synthetic HDF5 and gzipped CSV in reverse order. One of ten cells failed feature filtering. All nine retained coordinates and QC ratios matched their barcodes. Checked original file preservation, malformed dimensions, missing IDs, duplicates and invalid coordinates. Plain HDF5 and paired velocity imports still passed. No human specimen or production image was tested.

### clonotype-expansion · verified across two captures

[Yost et al.](https://doi.org/10.1038/s41591-019-0522-3) illustrate tracking clone frequencies across samples. [scRepertoire 2](https://doi.org/10.1371/journal.pcbi.1012760) and [clonalProportion](https://github.com/BorchLab/scRepertoire/blob/5a19277b6439a69ada8820d704a0a3e631835aeb/R/clonalProportion.R) motivate ranked occupancy. Overlap measures sharing instead. The [preparation script](../trusted-methods/README.md#paired-vdj-assignments) joins filtered Cell Ranger contigs before merging captures. Exact pairs are sensitive to sequence and gene calls. No raw read assembly, lineage reconstruction or depth correction.

Two 24-cell HDF5 captures with reversed annotation order each yielded 22 assigned cells, 13 clones, top-ten occupancy 19/22 and inverse Simpson 484/112. Verified perfect overlap, BCR identifier generation, duplicate calls, exclusion of ambiguous and incomplete pairs, and rejection of unassigned-only samples.

### differential-mast · verified with MAST 1.36.0

[MAST](https://doi.org/10.1186/s13059-015-0844-5), the [author mixed model example](https://github.com/bioc/MAST/blob/be3599932da0acecaf88391350f55cc354c1dccd/vignettes/MAST-Intro.Rmd#L234) and [Zimmerman et al.](https://doi.org/10.1038/s41467-021-21038-1) motivate donor-aware two-part analysis. Fit independent donors in two groups with one random intercept per donor in each component. Use the same prespecified gene panel to reproduce the detection covariate. The joint likelihood ratio tests require both components. Pseudobulk remains the scalable alternative. Do not apply this design to repeated samples.

On 1280 simulated cells across 16 donors, recovered detection log odds of 2.61 for the first gene and positive log2 change of 1.76 for the second. The other coefficient was near zero in both cases. Checked single-gene fitting, reversed direction and invalid replication, donor IDs and conflicting sample labels. Docker build pending.

### Visium HD input checkpoint

[Local extraction](../trusted-methods/README.md#labeled-visium-hd-regions) connects labeled 2 µm bins to the existing segment method. The synthetic HDF5 test exercises noncontiguous sparse columns, reordered labels, single-capture QC, exact segment sums, centroids and background UMIs. Duplicate, wrong-resolution, missing and all-background masks fail. No additional method counted. Whole-slide segmentation and testing on a real section remain open.

### expression-cbs · verified with DNAcopy 1.80.0

[Olshen et al.](https://doi.org/10.1093/biostatistics/kxh008) and [DNAcopy code](https://github.com/bioc/DNAcopy/blob/174ee6180959d73ddcdd2eaf91cd656dacf96383/R/segment.R) establish CBS for DNA arrays. [Tirosh et al.](https://doi.org/10.1126/science.aad0501) motivate spatial ordering of genes in single-cell expression. This local adaptation estimates change points in median-centered pooled log2 CPM ratios. Use one human specimen and a matched diploid reference with at least 20 cells per group. Inspect the per-cell chromosome-expression workflow for heterogeneity hidden by pooling. Lineage programs, dropout and annotation gaps confound interpretation. Validate with DNA data. The deprecated CHRLOC annotation must remain available and coordinates depend on the installed database.

The test recovered 61 genes around a planted 60-gene doubling (0.984 log2), a chromosome-wide decrease (−1.005), and shifts under 0.15 on five unaffected autosomes. It rejected sparse groups and insufficient loci. CopyKAT and single-cell clone calls remain open.

### xenium-transcripts · verified with matched CSV and HDF5

[Seurat QV convention](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/R/preprocessing.R#L2574-L2576) and [Janesick et al.](https://doi.org/10.1038/s41467-023-43458-x) motivate reviewing molecular quality alongside cell-level diagnostics. This local summary includes unassigned gene calls. Negative probes and codewords remain separate in xenium-controls. Assignment and nuclear fractions reflect segmentation and cell biology as well as assay performance. Preserve all cells and genes. A chunked fixture recovered 46/48 calls at Q20, 45/46 assigned and 18/45 nuclear, ignored a control and returned an undefined fraction for an empty cell. Mismatched totals, unknown barcodes, invalid overlap, negative QV and filtered sections failed. Parquet, molecule positions and boundary polygons remain open.

### pseudobulk-curvature · verified with edgeR 4.4.2

[SEA-AD](https://doi.org/10.1038/s41593-024-01774-5) motivates continuous donor-level progression. This adaptation uses the [edgeR joint QL test](https://github.com/bioc/edgeR/blob/af0343acbb3998d2d2bb3e3d259bbee17a2c8a7e/man/glmQLFTest.Rd) and [natural splines](https://stat.ethz.ch/R-manual/R-devel/library/splines/html/ns.html). Choose one population and independent samples with optional batch. Test only the two spline components beyond a log-linear trend. For a slope use design-deseq2, for repeated visits use longitudinal-voom, for cell pseudotime use tradeSeq. Avoid sparsely sampled extremes. Peak estimates are descriptive and assume a measured exposure without error.

In 36 synthetic specimens all eight planted peaks were recovered at zero, the median linear-control FDR exceeded 0.05, and one background gene passed 0.05. Tested with and without batch. Rejected confounding, inconsistent sample metadata and too few specimens.

### composition-permanova · verified with vegan 2.6-10 and permute 0.9-7

[Anderson](https://doi.org/10.1111/j.1442-9993.2001.01070.pp.x) and the [vegan manual](https://github.com/vegandevs/vegan/blob/29d863aa0995c0d563dabffd55a72d1dffe5044d/man/adonis.Rd) support a global distance-based comparison. Use one relative count vector per specimen with harmonized labels. Pool fields within the sampling unit. Strong dispersion differences or unequal sampling can complicate interpretation. Inspect group distances to medians. Compare with propeller for individual types and sample-diversity for within-sample heterogeneity. For paired specimens, fit donor first and restrict permutations to swaps within donors.

Eight synthetic pairs yielded 255 nonidentity permutations and P = 2/256 for a planted shift. The unrestricted branch yielded P = 0.001 on the same counts as a numerical check. Incomplete pairs, inconsistent specimen labels and identical compositions were rejected.

### spatial-icp · verified with RANN 2.6.2

[STUtility point alignment](https://github.com/jbergenstrahle/STUtility/blob/9a8f421499e58b13340ee386db07b0eba923c88c/R/Rigid_transformation.R) and [ICP](https://doi.org/10.1109/34.121791). Supply two sections in one prepared object with comparably sampled, asymmetric tissue masks and common physical units. Prefer spatial-register when matched landmarks exist. Inspect registered_x and registered_y against anatomical features before use. For a moving row vector p, compute p R + (dx, dy) using the returned matrix. Native coordinates and images are unchanged. Symmetry, tissue loss, differences in scale and deformation can invalidate an apparently close match. No expression or image alignment is performed.

The test recovered all 120 shuffled correspondences after rotation and translation, with RMSE below 1e-9. Adding coordinate noise gave RMSE 0.0146 and 119/120 reference coverage. Duplicate coordinates, collinear points and a single section were rejected.

### communication-nichenet · single-ligand metrics verified against author code

[NicheNet](https://doi.org/10.1038/s41592-019-0667-5) scores prediction of receiver response genes. [Prepare matched local priors](../trusted-methods/README.md#nichenet-offline-resources). Use a single labeled capture, explicit sender and receiver and independent response genes. Both ligand and receptor must pass detection. Check matched target counts. Subtract the matched response fraction from trapezoidal AUPR. Compare NATMI specificity, CellChat pathway summaries and communication-pseudobulk for donor-level expression contrasts. None establish causal transmission.

The HDF5 fixture tested expression filtering, perfect ranking, reversed matrix orientation, missing priors, too few targets and duplicate populations. For an optional reference check set NICHENET_TEST_MATRIX to the [authors’ 1,673 × 104 subset](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/data/ligand_target_matrix_test.rda) and NICHENET_TEST_SOURCE to [supporting_functions.R](https://github.com/saeyslab/nichenetr/blob/66f90d5eeafef280b2b2f339b3fd70ffec1781dd/R/supporting_functions.R). The test pins both hashes. With synthetic edges and 15 planted MMP2 targets, 102 eligible ligands matched upstream AUROC, AUPR, corrected AUPR and Pearson scores within 8e-16. The full Zenodo pair was unavailable here. No full-network, patient-cohort or MultiNicheNet validation claimed.

### communication-multinichenet · reduced group ranking verified

[Author workflow](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/prioritization.R#L119-L201), [MultiNicheNet preprint](https://doi.org/10.1101/2023.06.13.544751) and [NicheNet](https://doi.org/10.1038/s41592-019-0667-5). [Prepare one capture](../trusted-methods/README.md#nichenet-offline-resources) with the shared prior. All captures must measure the same gene set. Use one specimen per independent donor or one per arm per paired donor. Robust edgeR quasi-likelihood fits estimate signed sender and receiver changes. The response is induced receiver genes at prespecified FDR and log2 change cutoffs. Combine partner DE ranks, corrected AUPR scaled using the 1st and 99th percentiles and test-group joint detection support. Individual partner DE ranks average relative ranks of log fold change and signed negative log10 P. This four-component adaptation omits the two cell-type specificity terms and individual-sample priorities. Composite scores are descriptive. Use communication-pseudobulk for individual marginal tests or communication-nichenet for a predefined gene set.

Executed on 12 synthetic HDF5 captures with 15 planted targets, both with simulated scores and the hash-checked 104-ligand author subset from the previous checkpoint. The planted pair ranked first in paired and independent fits. MMP2 corrected AUPR was 0.991034 with synthetic receptor edges. Rejected repeated IDs under independence, incomplete pairs, reversed contrast without induced targets and duplicate priors. The single-capture upstream comparison also passed after changing import. Built packages and passed 39 focused checks. Full-resource and patient-cohort verification remain open.

### Visium HD matched-area checkpoint

The existing visium-hd-resolution method now accepts one standard 8 µm Space Ranger section. Select pool, set the fine assay to Spatial and retain unfiltered counts when possible. Barcode row and column indices are treated as zero-based. Only complete 2 × 2 blocks contribute to either resolution. Inspect excluded bins for mask loss. This estimand holds area and counts fixed and does not reproduce independently filtered Space Ranger 16 µm bins. Shuffled input conserved all retained UMIs and area, excluded two partial-block bins and increased one gene’s detection by 37.5 percentage points. Mixed resolutions and missing complete blocks failed. Both original two-assay tests and the new cases passed. No extra method counted.

### pseudobulk-quality-weights · verified with limma 3.62.2

[Liu et al.](https://doi.org/10.1093/nar/gkv412) and the [limma example](https://github.com/bioc/limma/blob/1c4b97114f1fd662b4a4b609cba4ebab72654822/man/voomWithQualityWeights.Rd) address heterogeneous library quality. Aggregate one population by independent donor with optional batch and numeric adjustment. Check that quality is not confounded with condition and compare against unweighted analyses. Biological outliers can be downweighted. Use longitudinal-voom for repeated donors and pseudobulk-treat for a minimum effect test. Numeric covariates must be present in metadata.

Among 20 donors the deliberately noisy specimen received the lowest weight (0.019). All 15 planted fourfold effects had FDR below 0.001 with estimates between 1.85 and 2.12 log2. Tests checked contrast reversal, continuous predictors, conflicting labels and confounded batch.

### Study metadata checkpoint

[Local study preparation](../trusted-methods/README.md#sample-covariates-for-multi-sample-analysis) adds explicit numeric and categorical design fields to multi-sample HDF5 imports. Verified on three captures with repeated donor, signed fractional time, age and genotype. All 27 retained cells after feature filtering had their expected sample values. Swapped names, missing fields across files, duplicate IDs, nonfinite times, empty labels and unsupported fields failed. This supports existing models and does not add another method. Users must still verify sample identity and units.

### Reference input checkpoint

[Local preparation](../trusted-methods/README.md#reference-and-query-preparation) joins raw reference and query HDF5 files on unique shared gene symbols. The server still takes one upload. Original reference depth includes excluded genes, so spacexr may warn about larger supplied totals. Confirm that the difference is entirely attributable to gene matching. Separate image and query files are needed for visualization.

A synthetic barcode and gene ordering test recovered 200/200 held-out Seurat labels. RCTD recovered all 30 pure profiles and the expected first-type mean within 0.15 of half on ten mixtures. All 40 rows of weights summed to one. Incomplete annotations and duplicate coordinates failed. The package build and 39 focused checks passed. No extra method counted.

### spatial-mclust · verified with mclust 6.1.1

[GraphST](https://doi.org/10.1038/s41467-023-36796-3) uses [EEE classification](https://github.com/JinmiaoChenLab/GraphST/blob/d62b0b7b6cd38ee285f3ac8cd67b7341a10bcc74/GraphST/utils.py#L9-L70), as does [STAGATE](https://github.com/QIFEIDKN/STAGATE_pyG/blob/ae1158ca8cf1eb6bb8ee198298552d44c9ac21db/STAGATE_pyG/utils.py#L202-L227). This imports the classification step only. Select a prespecified component count and an existing reduction. Use pca.banksy for spatial context. Plain PCA ignores proximity. BANKSY graph clustering uses a resolution parameter. The mixture instead assumes equal within-component covariance and returns membership uncertainty. Avoid inferring anatomical certainty from a high posterior or treating domains as biological replicates.

A simulated 300-location section recovered both 150-location regions exactly. Repeated runs matched. Missing image and excessive embedding dimensions were rejected.

### xenium-morphology · verified on ordered boundaries

[QuPath](https://doi.org/10.1038/s41598-017-17204-5) and [shape formulas](https://github.com/qupath/qupath/blob/4e6bfc31904be7ee39c10d457149cb962002e1f2/qupath-core-processing/src/main/java/qupath/lib/analysis/features/ObjectMeasurements.java#L368-L387) define circularity as 4π times area divided by squared perimeter and solidity as area divided by convex hull area. [Seurat](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/R/preprocessing.R#L2750-L2793) supports Xenium cell boundaries. Compare with xenium-qc for nuclear and reported cell areas. Simplified polygons can deviate from pixel masks.

Checked reverse barcode ordering, a filtered cell, clockwise concave and closed square boundaries, exact areas and perimeters, solidity 3/3.5, circularity π/4 and one flagged discrepancy among nine cells. Missing barcodes and a self-intersection failed. Real-section validation remains open.

### xenium-dispersion · verified on selected assigned Q20 molecules

[Bento](https://doi.org/10.1101/2022.06.10.495510) defines [shape-normalized dispersion](https://github.com/YeoLab/bento-tools/blob/7ca49cdb7070c5f25f4fdd90bc145bd9676d595e/bento/tools/_point_features.py#L481-L537). [Prepare selected genes and polygons](../trusted-methods/README.md#xenium-cell-coordinates-and-areas), then run xenium-morphology. Compare the mean squared distance of one gene’s molecules from the cell centroid to the exact planar polygon expectation. Uniform sampling has expected ratio one. Lower values indicate concentration nearer the center, higher values nearer the periphery. Shape, z projection, assignment, sampling depth and omitted genes limit interpretation. Xenium-transcripts summarizes quality and nuclear overlap without spatial moments.

A chunked test retained 72 molecules from nine cells across two genes. Square reference moments were 2/3 µm² and median ratios were zero and 1.5. Also checked a concave polygon centroid, filtered cells, low-quality and unassigned calls, missing moments and a threshold above coverage.

### qc-miqc · verified with miQC 1.18.0

[Hippen et al.](https://doi.org/10.1371/journal.pcbi.1009290) and the [author vignette](https://github.com/bioc/miQC/blob/3ec54291a784a9d26267eceac314ba81ffe86e79/vignettes/miQC.Rmd) support joint mitochondrial and complexity modeling. Start from nonempty whole-cell libraries before stringent filtering. Review component separation and inspect the scatter of detected genes against mitochondrial percentage by capture. Posterior probability and the final filterCells flag can differ because of boundary rules. A two-component fit may be inappropriate for homogeneous samples, nuclei or targeted panels. Compare with qc-scuttle for separate robust outlier cutoffs.

The synthetic test flagged all 300 deliberately separated low-quality cells in two captures, retained all 900 controls and preserved the full input with annotations. Missing mitochondrial markers and an undersized capture failed. The artificial separation does not measure accuracy on real cohorts.

### qc-dropletqc · verified with mclust 6.1.1

[DropletQC](https://doi.org/10.1186/s13059-021-02547-0) and the [author splicing alternative](https://github.com/powellgenomicslab/DropletQC/blob/5d7dadca4dbc2aa471ea6540792469e85f1281e5/vignettes/dropletQC.Rmd#L239-L252) use unspliced divided by spliced plus unspliced counts. Supply one capture with aligned RNA, spliced and unspliced assays. Inspect the fraction descriptively in nuclei. For labeled whole cells after empty-droplet removal, the [damage rule](https://github.com/powellgenomicslab/DropletQC/blob/5d7dadca4dbc2aa471ea6540792469e85f1281e5/R/identify_damaged_cells.R) combines high nuclear fraction with lower depth within a population. miQC instead uses mitochondrial percentage and complexity. Neither establishes viability.

The fixture recovered 75 low-depth high-fraction cells in population A and flagged none in B with stable depth. Checked exact totals after gene reordering, missing splicing assay, undersized groups and absent damage calls in fraction mode.

### donor-influence · verified with DESeq2 1.46.0

[DESeq2 outlier guidance](https://github.com/bioc/DESeq2/blob/d90821a3153a27b2a6b727df7188ea7a5b8929fd/vignettes/DESeq2.Rmd#L1907-L1959) motivates checking whether one donor dominates individual genes. Fit independent donors within one selected population without automatic replacement. The 99th percentile F reference summarizes large distances. Interpret it descriptively, especially with continuous exposures. Design leverage uses the unweighted model matrix. Review raw counts and clinical context before a prespecified sensitivity analysis. In contrast, pseudobulk-quality-weights estimates precision across genes and adjusts the model.

The fixture detected donor D5 for all 12 spiked genes among 16 donors, retained the original extreme counts and ranked D5 first in both group and continuous models. Checked F reference, leverage sums, confounded batch and conflicting donor labels.

### network-wgcna · verified with WGCNA 1.73

[WGCNA](https://doi.org/10.1186/1471-2105-9-559) and [blockwiseModules](https://github.com/cran/WGCNA/blob/61a2a7d38d88316d34bc75249cf1849cae33ab2e/man/blockwiseModules.Rd) model co-expression. The [hdWGCNA tutorial](https://github.com/smorabit/hdWGCNA/blob/099a331b2d93e39b349f381905d422bfd11f97b2/vignettes/basic_tutorial.Rmd#L289-L367) discusses signed networks and power selection. Use one cell type, one profile per independent donor and at least 20 donors. This implementation uses TMM log CPM donor pseudobulks instead of metacells. Investigate batch effects before interpreting modules. GENIE3 scores candidate directed edges, while these modules describe undirected association. Report power sensitivity, review module stability and avoid outcome-based feature selection.

Power 8 recovered two of three planted modules among 40 donors. At power 12 all three groups of 50 genes were assigned to distinct modules and absolute eigengene correlations with planted signals exceeded 0.95. Both settings are exercised. The fixture rejects too few donors or expressed genes. The reviewed catalog reached 90 methods with donor-influence, so the catalog ceiling and its rejection test now cover 120 methods and reject 121. Individual method limits and digest checks remain in place.

### integration-kbet · verified with kBET 0.99.6

[Büttner et al.](https://doi.org/10.1038/s41592-018-0254-1), [upstream code](https://github.com/theislab/kBET/blob/afc5f431bcbefd73267acc066a0f2e4eaa10a355/R/kBET.R) and [Luecken et al. integration benchmark](https://doi.org/10.1038/s41592-021-01336-8) motivate checking batch mixing alongside biological conservation. Use technical batches within shared populations. Fix neighborhood size and compare observed rejection with shuffled labels across embeddings. This uses original kBET on supplied coordinates. The benchmark’s graph-specific adjustments are omitted. LISI summarizes local diversity, while kBET measures departures from population-level batch proportions. Do not optimize removal of real donor or disease effects.

Two populations of 400 cells had rejection rates of 0.0275 under mixing and 1.0 under complete separation. Shuffled rates were below 0.06. Verified seeded repeats and rejection of missing batch coverage.

### donor-dream · verified with variancePartition 1.36.3

[Dream](https://doi.org/10.1093/bioinformatics/btaa687) and the [author tutorial](https://github.com/bioc/variancePartition/blob/c06d832b214f9a753c44565d40844e8c23d7a0d6/vignettes/dream.Rmd#L138-L168) address repeated measurements. To compare disease groups with multiple regions per donor, aggregate one selected population per specimen. Use donor_code as a random intercept and optionally stratum as the shared anatomical region. Require independent donors between arms and at least two specimens per donor. Fixed region effects assume a common group difference across regions. Gene-specific donor variances differ from longitudinal-voom’s consensus correlation. Use paired pseudobulk for within-donor condition switches.

The fixture recovered all six planted group changes at FDR below 0.001 across 24 specimens from 12 donors while separating region effects. Tested with and without region adjustment. Rejected donors assigned to both conditions, confounded region and singleton donor. The reviewed Bioconductor 3.22 vignette targets 1.40.2. Deployment dependencies still need an image build.

### Private image build checkpoint

The first scientific-base build failed at COPY because the velocity installer was excluded from the Docker context. Updated the allowlist and added a private-profile trusted package option to the image builder. The builder test verifies that changing the option or installer changes the cache key without contacting a registry. The local Docker retry is separate from the successful workflow package builds. No deployment or registry publication.

### xenium-marker-purity · verified with sparse synthetic counts

The [independent Xenium benchmark](https://github.com/Moldia/Xenium_benchmarking/tree/50249f7d03d9cfc1453c4b81ef3b1053c4d23052) covers 25 datasets and includes [directed co-expression purity](https://github.com/Moldia/Xenium_benchmarking/blob/50249f7d03d9cfc1453c4b81ef3b1053c4d23052/xb/calculating.py#L200-L319). [Combine matching raw files locally](../trusted-methods/README.md#reference-and-query-preparation). Condition on cells expressing each gene in turn. For reference probabilities below 5%, subtract the mean positive excess in the imaging assay from one. Require minimum detection in both assays. Compare with xenium-controls for technical background and morphology for boundary quality. Cell composition and detection sensitivity can alter this score without segmentation error. Never use multi-cell Visium spots as segmented cells.

A clean reference match scored one. Ten extra joint detections yielded directed probabilities 10/50 and 10/60 and the expected purity 0.816667. Excluded an unmeasured gene. Missing negative pairs and insufficient cells failed.

### Xenium Parquet input and image checkpoint

The [offline adapter](../scripts/prepare-xenium-parquet.mjs) projects cells, transcripts and ordered boundaries into the existing CSV workflows in 65,536-row batches. Four Vitest cases passed including multi-group reads, leading zeros, quoted features, boolean overlap, unassigned molecules, missing columns, malformed overlap and overwrite refusal. No new method counted. Vendor-scale memory and codec coverage remain unverified.

The private scientific image now passes the velocity source copy step. Both local build attempts stopped at BiocManager because the CRAN index was inaccessible (HTTP 403 on the host). Rebuild on a network with CRAN and Bioconductor access before deployment.

### integration-asw · verified locally

[Luecken et al.](https://doi.org/10.1038/s41592-021-01336-8) compare integration methods on both goals. The [scIB implementation](https://github.com/theislab/scib/blob/cd67913396b4c0430710b3d90f1d1841f5fa4468/scib/metrics/silhouette.py) uses global distances for labels and within-label distances for batches. kBET instead tests local batch composition. Supply independent labels, balanced coverage and at most 5,000 cells. Exact eight-cell geometry matched hand calculations for both scores (0.9154322 and 0.5333333) within 1e-12 using cluster 2.1.8.1. Complete confounding and one label failed.

### spatial-geary · verified locally

[Squidpy](https://doi.org/10.1038/s41592-021-01358-2) supports [Geary’s C](https://github.com/scverse/squidpy/blob/bc94c0c54d0b07d4bc7fcf7d685644e3272d861b/src/squidpy/gr/_ppatterns.py) alongside Moran’s I. Squared neighbor differences emphasize abrupt changes. Use a prespecified gene and radius in consistent units. The row-standardized grid statistic matched 0.1056 within 1e-12 with permutation p=0.001. FOV and metadata agreed, splitting the grid removed all ten cross-field edges, and absent genes, duplicates and empty graphs failed. Field tests cannot establish donor effects.

### transfer-expression · verified on a synthetic reference bundle

[Stuart et al.](https://doi.org/10.1016/j.cell.2019.05.031) and [continuous transfer](https://github.com/satijalab/seurat/blob/51b449b477fd3f63593f6c783daaac8d72a06dc6/R/integration.R#L3269-L3274) support feature imputation alongside classification. One held-out marker projected onto 200 query cells with correlation 0.9999998 against simulated class on well-separated populations. The HDF5 test covered shuffled feature order, barcode alignment, target exclusion, missing genes and leakage rejection. Synthetic separation does not estimate real cross-platform accuracy. Keep predictions out of count-based tests.

### communication-multinichenet 2.0.0 · six-term group ranking

Added the two missing expression terms using [TMM log CPM and group averaging](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/expression_processing.R#L270-L278) and [population-condition scaling](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/prioritization.R#L131-L138). The comparison set is explicitly limited to the two populations and two conditions. Retained the original mean in priority_four. Rebuild and review the updated package before use. This extends one existing method.

Both 12-capture fixtures passed with simulated priors and the authors’ 104-ligand target subset using synthetic receptor edges. Both planted specificity terms were 1.001, the six-term priority was 1.0005 and the planted pair ranked first for paired and independent fits. Invalid designs still failed. The subset cannot establish performance on a full prior or clinical cohort.

### communication-target-correlation · verified locally

[MultiNicheNet](https://doi.org/10.1101/2023.06.13.544751) computes [partner products](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/expression_processing.R#L950) and [receiver target correlations](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/lr_target_correlation.R#L174-L188). This tests a prespecified pair in one condition, complementary to the two-condition group ranking. Supply independent samples, one per donor, with at least eight donors. Joint expression and each target must be detected in five. Avoid choosing targets using the same cohort. Control BH jointly across conventional Pearson and donor-permuted Spearman tests. In 12 simulated donors, TMM products matched hand calculations, Pearson r was 0.99878 for a planted response and Spearman coefficients were +1 and −1 with permutation p=0.001. Duplicate donors, multiple conditions, missing genes and self-comparison failed.

### spatial-spotsweeper · verified locally

The [SpotSweeper tutorial](https://github.com/bioc/SpotSweeper/blob/2a9e4a7ebccffe29682abfd49d0cc3e047d49806/vignettes/getting_started.Rmd#L109-L141) and [localOutliers](https://github.com/bioc/SpotSweeper/blob/2a9e4a7ebccffe29682abfd49d0cc3e047d49806/R/localOutliers.R#L108-L129) compare each spot to nearby tissue. This complements global QC when tissue layers differ in RNA content. Apply the [spatialEco formula](https://github.com/cran/spatialEco/blob/e4db12b0d3fe254e8237453a9b2ba74554e645c0/R/outliers.R) including the center. The two-field fixture flagged exactly the planted low-count and mitochondrial spots. All 60 depth scores in the first field matched an independent distance-sort calculation within 1e-10. Missing mitochondrial genes, zero MAD and duplicate locations were checked. Inspect flags alongside histology. Neighborhoods can bridge tissue gaps and tied distances on HD grids may change which spots enter the score.

### composition-crumblr · verified locally with crumblr 1.2.0

[Hoffman and Roussos](https://doi.org/10.1101/2025.01.29.635498) and the [author tutorial](https://github.com/bioc/crumblr/blob/7537bb36fa9e8caa25c5cf593ccc5e0a2248578f/vignettes/crumblr.Rmd#L83-L143) support precision-weighted composition models. Propeller transforms individual fractions. This method uses the geometric mean of all included populations as denominator. Keep the population set fixed. Across 20 specimens and eight types, every centered log ratio agreed with an independent calculation including a zero count. The planted type shifted 1.305 natural-log units with paired or independent models. Incomplete pairs and repeated independent donors failed. Local plotting dependency ggtree 3.14.0 differs from the image target. TBB load warnings did not prevent model fits. Scientific image validation remains open.

### visium-hd-enact · verified on a synthetic 2 µm region

[ENACT](https://doi.org/10.1093/bioinformatics/btaf094) assigns [overlap weights](https://github.com/Sanofi-Public/enact-pipeline/blob/5cf6f2a3612589cecdfabaafd682005c5166f8f1/src/enact/assignment_methods/weight_by_area.py) to ambiguous bins. This complements hard label expansion. The [region extractor](../scripts/prepare-hd-region.R) takes precomputed fractions and preserves their barcode mapping through HDF5. One shuffled region with half and quarter intersections assigned 2646.25 UMIs and left 213.75 unassigned. Marker and segment totals agreed exactly. Overfull, single-entry and conflicting shared bins failed. The existing hard assignment fixture also passed. Full image segmentation and independent clinical validation remain open.

### communication-multinichenet 2.1.0 · specimen evidence

The [author sample table](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/R/prioritization.R#L205-L210) joins group priority to specimen data. It standardizes [three products per pair](https://github.com/saeyslab/nichenetr/blob/66f90d5eeafef280b2b2f339b3fd70ffec1781dd/R/utils.R#L17-L28). Use these to inspect heterogeneity without treating the repeated group score as independent evidence. Mean expression uses library-size normalized log2 counts across the full capture set. Both 12-capture fixtures passed with 10 simulated and 104 author-subset ligands. An independent calculation matched mean products and z scores within 1e-9. The larger fixture verified the 100-pair cap. Synthetic receptors and a single sender-receiver combination remain limitations. No new method counted.

### trajectory-paga · verified locally

[Wolf et al.](https://doi.org/10.1186/s13059-019-1663-x) and [Scanpy 1.11.5](https://github.com/scverse/scanpy/blob/cf8b46dea735c35a629abfaa2e1bab9047281e34/src/scanpy/tools/_paga.py#L177-L211) test graph connectivity against expected edges. Use before choosing a root for Slingshot. The R implementation uses a fixed number of directed neighbors excluding self and an undirected spanning forest of positive links. On 60 synthetic cells it matched 55 independently counted edges and connectivity 0.81125, retaining a disconnected third group. Mixed labels produced a connected tree and capped scores. Single-state and duplicate-point inputs failed. Graph topology alone cannot establish differentiation direction.

### spatial-spanorm · verified locally with SpaNorm 1.4.0

[Salim et al.](https://doi.org/10.1101/2024.05.31.596908) and the [DLPFC vignette](https://github.com/bioc/SpaNorm/blob/3627d0d79e8fe58885854bd7ac9b94922eaff84e/vignettes/SpaNorm.Rmd#L115-L139) address location-dependent library effects. Simple total-count scaling applies a common factor across genes at each location. Inspect both approaches when anatomy tracks depth. On a 400-spot section, the planted domain contrast remained 2.377 log2 units and background expression correlation with simulated depth was −0.210. Raw counts were unchanged, a zero gene was removed and multiple fields were rejected. The small fixture emitted an SVD efficiency warning. The new assay is data-only.

### spatial-tps · verified locally

[Bookstein](https://doi.org/10.1109/34.24792) and [scikit-image](https://github.com/scikit-image/scikit-image/blob/e8a42ba85aaf5fd9322ef9ca51bc21063b22fcae/skimage/transform/_thin_plate_splines.py) support smooth landmark interpolation. Prefer rigid registration for undistorted sections. Compare held-out error and inspect deformation, especially outside the landmark hull. Use two fields with numeric coordinates and a shared ID per anatomical pair. Leave unmarked entries blank. The affine fixture recovered a sixfold area change with held-out RMSE below 1e-9 and flagged the single extrapolation. Nonlinear predictions matched independent SciPy RBFInterpolator values within 1e-8. Folding and duplicate IDs failed. The method changes coordinate metadata only and does not warp images.

### Registration input checkpoint

[Prepare section metadata](../trusted-methods/README.md#section-coordinates-and-registration) for an original 10x expression matrix and one coordinate CSV per section. The multi-sample checkpoint accepts reused barcodes across fields and carries landmark identities through merging. Rigid landmark alignment, thin-plate spline registration and unlabeled ICP all recovered a known translation within 1e-8 after two shuffled CSV imports. Missing barcodes, reused landmarks and incomplete section preparation failed. Processing is coordinate-only. No extra method counted.

### donor-variance · verified with variancePartition 1.36.3

[Hoffman and Schadt](https://doi.org/10.1186/s12859-016-1323-z) and the [author tutorial](https://github.com/bioc/variancePartition/blob/c06d832b214f9a753c44565d40844e8c23d7a0d6/vignettes/variancePartition.Rmd#L348-L349) partition variability across sources. Use one population and crossed donor and batch IDs. Unlike dream contrasts this describes heterogeneity without testing a condition effect. In 40 libraries from ten donors across four batches the planted genes had donor fraction 0.988 and batch fraction 0.995 respectively. All 60 rows summed to one. Confounding and within-sample label changes failed. Local version differs from the target image.

### niche-glmm · verified locally

[Weber et al.](https://doi.org/10.1038/s42003-019-0415-5) and [diffcyt](https://github.com/bioc/diffcyt/blob/d8003b36f12c7319a596d9959b53941ea57737c6/R/testDA_GLMM.R#L19-L35) motivate binomial models with sample overdispersion. Spatial adaptation uses separate field and donor intercepts. Field-averaged proportions in niche-abundance provide an alternative estimand. Prespecify one common label, use unique nonoverlapping fields and avoid additional unmodeled specimen nesting. With 144 fields the conditional odds ratios were 2.966 paired and 2.959 under independent labels against an injected log odds ratio of 1.2. Reusing paired donors as independent units and conflicting field IDs failed. Wald inference is approximate.

### Nested spatial input checkpoint

The section adapter now carries optional cell_type and niches labels from per-barcode CSV files. The merged HDF5 fixture preserved labels including spaces and plus signs in two shuffled sections. Empty labels and inconsistent columns failed. Use consistent annotation definitions across sections. No additional method counted.

### spatial-niches 1.1.0 · shared niche definitions

Extended the [Seurat neighborhood workflow](https://satijalab.org/seurat/articles/seurat5_spatial_vignette_2) to independently construct field graphs and jointly scale and cluster profiles. Prepare [annotated sections](../trusted-methods/README.md#section-coordinates-and-registration) with common cell labels. Original FOV tests passed. Two coincident fields occupied by different populations showed no cross-field contributions. Swapping two domains between fields retained consistent niche identity with 50 observations per domain per field. Duplicate centroids within a field failed. Rebuild the imaging-niches combination at 1.1.0. No extra method counted.

### spatial-spotlight · verified locally with SPOTlight 1.14.0

[Elosua-Bayes et al.](https://doi.org/10.1093/nar/gkab043) and the [kidney vignette](https://github.com/bioc/SPOTlight/blob/fb783eb6f77ff1eac00c5885bd6b79c5ffd1f7bd/vignettes/SPOTlight_kidney.Rmd#L196-L217) use reference markers to initialize nonnegative matrix factorization. RCTD instead fits mixtures with platform correction. This marker-only fit requires sufficient coverage of every reference class. On the shared HDF5 fixture with reordered features, 30 pure spots matched their dominant type. Ten equal mixtures averaged 0.49690, 0.50127 and 0.00183. Weights summed to one and rare or missing reference labels failed. Independent tissue validation remains open.

### xenium-morphology 1.1.0 · disconnected cell outlines

Preserve explicit part_id through Parquet projection, CSV, HDF5 and the worker. Aggregate disjoint outer rings by area, use the parallel-axis theorem for the second moment and a common convex hull for solidity. Two 2 µm squares four micrometers apart gave area 8 µm², perimeter 16 µm, solidity 2/3 and second moment 14/3 µm². Touching, crossing and nested rings failed. Both morphology and downstream dispersion fixtures passed, as did all five Parquet cases. Holes and full segmentation masks remain open. No extra method counted.

### communication-spatial-cellchat · verified locally with CellChat 2.1.2

[Jin et al.](https://doi.org/10.1038/s41596-024-01045-4) and the [spatial tutorial](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/tutorial/CellChat_analysis_of_spatial_transcriptomics_data.Rmd#L175-L184) model communication under distance constraints. Use one annotated field. Convert native coordinates to micrometers with ratio, using 1 for native Xenium µm and a measured pixel scale for images. This uses the hard distance gate alone. Comparative CellChat instead contrasts two pooled networks without geometry. Testing 80 synthetic cells with the same expression found seven A-to-B signals at 5 µm and none at 50 µm with a 20 µm radius. No reverse signal was called and mixed fields failed. Nominal permutation screening cannot establish signaling or population-level effects.

### Spatial assay parameter correction

Catalog review during spatial CellChat uncovered an incorrect cell-type selector where Geary, SpotSweeper and SpaNorm expected an assay. The direct R fixtures had supplied that field independently. Rebuild all three at 1.0.1 and replace any 1.0.0 imports. Corrected the forms, added a catalog-wide test for literal R parameter lookups and passed 15 focused checks. Replayed all four spatial fixtures with resolved form values and their respective numerical test overrides. All passed.

### transfer-scmap · verified locally with scmap 1.32.0

[Kiselev et al.](https://doi.org/10.1038/nmeth.4644), the [author vignette](https://github.com/bioc/scmap/blob/8fee1fcd119b066e3d9322f633b5d686b90cca47/vignettes/scmap.Rmd#L70-L104) and [independent classification benchmark](https://doi.org/10.1186/s13059-019-1795-z) support centroid projection for reference annotation. Use the same HDF5 bundle as transfer-labels. Seurat transfers through shared anchors. scmap-cluster uses agreement between similarity measures on reference dropout features. The interleaved 200-cell query matched both planted classes at threshold 0.7 and rejected all at 1. Missing reference labels failed. Scores are descriptive and dropout features may be sensitive to platform changes.

### Offline communication prior checkpoint

The [local exporter](../scripts/prepare-cellchat-links.R) restricts [CellChatDB](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/tutorial/CellChat-vignette.Rmd) to single-gene secreted pairs. CellChat 2.1.2 yielded 624 human and 628 mouse links and refused overwrite. This alternative omits complexes and cofactors. It changes eligibility and does not replace a ligand-target matrix.

Set NICHENET_TEST_LINKS=cellchat alongside the existing NICHENET_TEST_MATRIX and NICHENET_TEST_SOURCE paths for both communication tests. Six real human links were matched to the authors’ target subset. With planted counts, MIF–ACKR3 ranked first in paired and independent group analyses, and the single-capture activity metrics agreed with upstream within 6.2e-16. Full-network and independent patient validation remain open. No extra method counted.

### communication-roles · verified locally with CellChat 2.1.2

The [author workflow](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/tutorial/CellChat-vignette.Rmd#L425) and [network implementation](https://github.com/jinworks/CellChat/blob/a0d3b2d231d46c8787177fffeac908270c253747/R/analysis.R#L201-L276) infer population roles within one pathway. The built-in ranks interactions and compare-cellchat contrasts conditions. Here a planted CXCL chain in 120 cells gave directed strengths of 0.6434 and 0.6422, middle-node betweenness 1, endpoint betweenness 0 and PageRank summing to 1. Mixed specimens failed. Permutation screening is nominal and graph position cannot establish mediation.

### programs-nmf · verified locally with RcppML 0.3.7

[Kotliar et al.](https://doi.org/10.7554/eLife.43803) motivate mixed program usage within cells. This [RcppML fit](https://github.com/cran/RcppML/blob/10d0c0f9a7706a18036186d50b21b7600b6e08a3/R/nmf.R) is a single fixed-rank decomposition. For consensus stability use [cNMF](https://github.com/dylkot/cNMF). WGCNA groups correlated genes and UCell scores predefined sets. In 180 cells with two planted programs the estimated usage correlated above 0.99 with truth, mixed cells averaged within 0.05 of half, top 20 genes matched, relative error was 0.1523 and mixed specimens failed. Check other ranks and seeds before interpretation.

### normalize-adt · verified locally with dsb 2.0.1

[Mulè et al.](https://doi.org/10.1038/s41467-022-29356-8) and the [no-empty-droplet tutorial](https://github.com/cran/dsb/blob/c69aafaa537361762969aae8793dec9ffdaaa987/vignettes/no_empty_drops.Rmd#L30-L40) support a filtered capture with a separate ADT assay. Use measured empty droplets when possible. The empirical negative population assumption can fail for ubiquitous proteins. The DSB data layer preserves the original ADT counts used by CLR-based WNN. In 400 cells with 32 proteins, two opposing markers separated by over 1.5 units both with two isotypes and without controls. Missing control names failed.

### spatial-cpd · verified locally against pycpd

[Coherent point drift](https://doi.org/10.1109/TPAMI.2010.46) estimates a smooth displacement field without the matched landmarks of TPS. Use rigid ICP first for rotation and inspect comparable tissue masks. [Spateo](https://github.com/aristoteleo/spateo-release/blob/1bd8a35e6e7b0dfc712d76b1c32987dc06652774/spateo/alignment/methods/morpho_class.py) also models molecular features. Here geometry alone can erase real biological differences. Sampled Jacobians cannot exclude folds elsewhere.

On a shuffled 120-point nonlinear warp, the 15th update matched [pycpd](https://github.com/siavashk/pycpd/blob/e5ca02d2501fb4b633c1664de939c336ffa2349e/pycpd/deformable_registration.py) to 8.4e-15 normalized units. Final bidirectional RMSE was 0.000012 with complete coverage. Collinear coordinates failed.

### pseudobulk-slopes · verified locally with edgeR 4.4.2

[OSCA](https://bioconductor.org/books/release/OSCA.multisample/multi-sample-comparisons.html) motivates donor-level aggregation. The [QL F-test](https://github.com/bioc/edgeR/blob/af0343acbb3998d2d2bb3e3d259bbee17a2c8a7e/man/glmQLFTest.Rd) targets the difference of slopes for independent donors. Use timecourse-interaction for repeated visits or design-deseq2 for categorical interactions. On 24 donors adjusting for batch and another numeric predictor, planted differences +1 and −1 yielded +0.950 and −0.935 with BH below 0.01, while a shared trend gave −0.014 with BH 0.986. Confounded batch and disjoint ranges failed.

### Xenium morphology 1.2.0 · nested ring support

Use the [even-odd rule](https://www.w3.org/TR/SVG2/painting.html#FillRuleProperty) only with explicit ring IDs and known nesting semantics. Perimeter includes inner boundaries. Signed areas weight centroid and second moment. The end-to-end geometry fixture passed with either orientation of a unit square inside a two-micrometer square (area 3, perimeter 12, moment 5/6), an island restoring 0.25 square micrometers, and default rejection of nesting. Contact and intersection remain invalid. This extends the existing method.

### Whole-section HD input checkpoint

[Bin2cell](https://doi.org/10.1093/bioinformatics/btae546) motivates collapsing bins before analysis. The [local converter](../scripts/prepare-hd-cells.R) streams sparse counts for all filtered 2 µm bins with supplied hard labels. It keeps the barcode map and cell totals in memory. The worker accepts validated section coordinates on single captures as well as multi-section jobs. Raw whole-slide bin upload remains outside the server contract.

With shuffled labels and six blocks, 5100 assigned and 1665 background UMIs reconciled exactly, including the loaded coordinates. Missing and duplicated barcodes failed. The multi-section regression passed. A separate sparse simulation of one million bins and 50000 segments returned 500000 entries of two UMIs each. This tests scale on synthetic data only. No additional method counted.

### visium-hd-watershed · verified locally with EBImage 4.52.0

[Pau et al.](https://doi.org/10.1093/bioinformatics/btq046) and the [EBImage tutorial](https://github.com/bioc/EBImage/blob/6f9e0ab7863da69645a0c341a7a1e4aba631132b/vignettes/EBImage-introduction.Rmd#L550-L557) describe distance-map watershed. This uses a calibrated threshold on a registered bright nuclear stain. Bin2cell also supports learned segmentation. Stain alignment, H&E processing and whole-cell boundaries remain separate questions.

A simulated 600-bin HDF5 region with a 4-pixel-per-bin PNG passed through QC, segmentation and aggregation. Two touching nuclei separated, a third was retained, a tiny artifact was removed and 55 assigned bins reconciled with excluded UMIs. Dropped bins failed. Reimport visium-hd-segments 1.1.0 to chain both workflows.

### network-cistarget · verified locally against RcisTarget source

[SCENIC](https://doi.org/10.1038/nmeth.4463) prunes coexpression modules with motif evidence. The [author tutorial](https://github.com/bioc/RcisTarget/blob/20d91a8eceeffca65179578c181990cb82ef3ac6/vignettes/RcisTarget_MainTutorial.Rmd) and [exact recovery algorithm](https://github.com/bioc/RcisTarget/blob/20d91a8eceeffca65179578c181990cb82ef3ac6/R/priv_calcErn.R) guide the R implementation. GENIE3 predicts expression and AUCell scores activity. Here one fixed module is evaluated against a complete ranking background with user-supplied direct motif IDs. No automatic network construction.

Using 75 genes from the first motif in the [ctxcore test database](https://github.com/aertslab/ctxcore/tree/f76e0cf48d3262889646fb2d2fabb1df3b87f5df/src/resources/tests), recovery AUC and NES agreed with the original R functions within 2e-16 and all five peak ranks agreed. This tiny background was used only for arithmetic checks. A synthetic 200-motif Feather file with 1000 genes passed through the Python converter and R loader, recovered exactly 20 supported targets at peak 19, and lost support after changing the direct annotation. Missing prior and overwrite failed. Full human ranking download returned HTTP 403. Full database verification remains open.

### clonotype-coverage · verified locally with iNEXT 3.0.2

[scRepertoire](https://github.com/BorchLab/scRepertoire/blob/5a19277b6439a69ada8820d704a0a3e631835aeb/R/clonalDiversity.R) motivates accounting for unequal repertoire sampling. [iNEXT](https://doi.org/10.1111/2041-210X.12613) compares at equal completeness using [estimateD](https://github.com/cran/iNEXT/blob/4a545055d54b91bfff3f70e39ad13bb826111685/man/estimateD.Rd). Expansion describes concentration and overlap measures sharing. Here two samples reached 75% estimated coverage at depths 36.75 and 25.16. Richness 23.34184 agreed with interpolation of hypergeometric expectations to 0.001. Verified single-specimen use, unassigned exclusion, rejection of all singletons and rejection of extrapolation.

### donor-nebula · verified locally with nebula 1.5.9

[He et al.](https://doi.org/10.1038/s42003-021-02146-6), the [author vignette](https://github.com/cran/nebula/blob/47b39a4421a98648a6814766f09eeb38b1c68106/vignettes/nebula_example.Rmd) and [SEA-AD code](https://github.com/AllenInstitute/SEA-AD_2024/blob/126b3cf77095c4e0ac851ff579895b0e02c2d790/Single%20nucleus%20omics/04_Differential%20expression%20analysis/run_nebula.py#L178-L190) support cell-level count modeling with donor random effects. Use donor-dream for repeated sample pseudobulks. Tested using future 1.83.0 and parallelly 1.50.0 because the older local versions lacked required plan support. TBB libraries warned locally during loading. Single-worker fits converged.

Fifty donors with shuffled cells, batch and a numeric adjustment gave natural-log effects +0.919 and −0.974 for +1 and −1. One simulated null gene was a false positive (BH 0.0034). Its log2 slope 0.202 also appeared in the per-donor log proportion fit (0.213, p 0.0051). This is an implementation check, not evidence of calibration. Thirty donors and collinear covariates failed.

### replication-metaneighbor · verified locally with MetaNeighbor 1.30.0

[Crow et al.](https://doi.org/10.1038/s41467-018-03282-0) and the [author vignette](https://github.com/bioc/MetaNeighbor/blob/294c0f5571a3bf4444cb0cb23358ee81d2c45535/vignettes/MetaNeighbor.Rmd#L382-L389) assess populations across independently labeled cohorts. scmap predicts individual identities. MetaNeighbor evaluates reciprocal population similarity. In 480 cells with three populations under different names, all three expected pairs were reciprocal with AUROC 1 using 195 shared variable genes. One study was rejected. Treat these as descriptive similarities and avoid training the labels on the same joint graph.

### composition-dm · verified locally with MGLM 0.2.3

[Zhang et al.](https://doi.org/10.1080/10618600.2016.1154063) and the [MGLM tutorial](https://github.com/cran/MGLM/blob/2d3d14956f2e0beaa6f5d403b20d42723adb1254/vignettes/mglm_vignette.rmd#L17-L42) describe fitting multivariate count distributions. [scCODA](https://doi.org/10.1038/s41467-021-27150-6) illustrates Dirichlet-multinomial modeling in single-cell studies. Here a global likelihood ratio compares the entire concentration vector, including dispersion. Use composition-permanova for paired distance tests or composition-crumblr for population-level contrasts. Supply donor IDs to detect repeated observations. Interpret the asymptotic test cautiously for small groups or sparse populations.

With 60 independent donors and 12000 simulated cells, the three-degree-of-freedom statistic of 148.20 agreed with a separate log-gamma likelihood calculation and independently optimized null within 0.001. Matched count distributions gave P above 0.99. Repeated donors, one group and a population missing from one arm failed.

### Stopping checkpoint

Built 120 method packages and six combinations. All 15 focused release and trust tests passed. The earlier numerical rerun completed all 111 selected R scripts through communication-roles. Later workflows passed separate fixtures. The full production image build and outstanding literature gaps remain open. Work stopped at the user's request.

### Native workflows and catalog browser · 123 entries

These checkpoints extend the earlier focused methods. The [guide](workflow-guide.md) counts installable workflows, including individual diagnostics and tests. It groups them by six common tasks. The earlier single-ligand NicheNet and two-population MultiNicheNet entries remain available for narrower questions.

- **[cell2location](https://doi.org/10.1038/s41587-021-01139-4)** · [Author tutorial](https://github.com/BayraktarLab/cell2location/blob/afb07fda7f89458e44a4afdf21c26aeb7251ebfa/docs/notebooks/cell2location_tutorial.ipynb). Ran RegressionModel and Cell2location with CPU torch, 150 reference cells, 200 genes and 40 synthetic spots. All 30 pure spots had the correct dominant class. Both contributing classes exceeded the absent class on average in ten mixtures. Verified 660 loss records, spot IDs, ordered quantiles and rejection of an undersized class. Short training establishes behavior on this fixture only. Compare RCTD or SPOTlight for mixture weights.
- **[NicheNet Seurat](https://doi.org/10.1038/s41592-019-0667-5)** · [Author wrapper](https://github.com/saeyslab/nichenetr/blob/66f90d5eeafef280b2b2f339b3fd70ffec1781dd/vignettes/seurat_wrapper.Rmd). The aggregate workflow recovered the planted top ligand with AUROC above 0.99, planted targets and receptor weight. Missing weights were rejected. Use a prespecified response with the earlier scoring method when no condition contrast exists.
- **[MultiNicheNet panel](https://doi.org/10.1101/2023.06.13.544751)** · [Author implementation](https://github.com/saeyslab/multinichenetr/blob/f1db92cf1ef72fee6edfa570d0bd6055d943a064/vignettes/basic_analysis_steps_MISC.Rmd). Ran the upstream two-condition analysis on 12 captures with three populations. Six paired donors and twelve independent donors both recovered the planted A to B ligand first in the treated group. Incomplete pairs and repeated donor IDs under independent sampling were rejected. A population lacking qualifying DE may drop out as receiver. The ten-link test elicited low-network-coverage warnings. Inspect actual coverage before interpretation.

The two earlier communication fixtures passed again. The [resource checks](../r-backend/tests/test_nichenet_resources.R) exercised 10,001,000 synthetic scores, unordered weights, missing weights, overwrite protection and a simulated checksum failure. Zenodo returned HTTP 403, so full published priors and independent patient data remain unverified. See [setup](../trusted-methods/README.md#two-condition-workflows) for local preparation. The trusted image needs a rebuild before deployment.

Built all packages and compared each of the 123 single-step browser packages with its serialized build output. The frontend build and category/search/install test passed. Two Docker builds stopped before the optional layer because CRAN's package index was inaccessible and BiocManager could not install. Numerical checks used local R and Python environments.
