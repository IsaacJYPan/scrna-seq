# Choosing a single-cell or spatial workflow

Start with the independent biological unit. A donor who contributes two samples provides one pair. Ten sections from one specimen still describe one specimen. Before fitting a model, record donor, sample, condition, batch and any section or field IDs. Keep raw counts for expression tests and the annotation version for composition tests.

This targeted review uses study repositories and author tutorials. It maps examples to the trusted library and proposes missing analyses. It does not establish full paper reproduction.

## What the studies require

| Assay and example | Study question and design | What the app can use and what is missing |
| --- | --- | --- |
| scRNA-seq · [Kang et al., Nature Biotechnology](https://doi.org/10.1038/nbt.4042) and [Seurat IFN-β tutorial](https://github.com/satijalab/seurat/blob/master/vignettes/integration_introduction.Rmd) | Which PBMC types respond to stimulation in aliquots from the same people? | Integrate for shared labels. Use donor-blocked pseudobulk for within-type expression and paired abundance for changes in representation. A tutorial object with only stimulation labels cannot recover pairing. Require donor assignments from the study. |
| snRNA-seq · [Gabitto et al., Nature Neuroscience](https://doi.org/10.1038/s41593-024-01774-5) and [SEA-AD analysis notebooks](https://github.com/AllenInstitute/SEA-AD_2024) | How do brain cell populations vary across donors along a neuropathology continuum? | Record intronic counting policy and inspect ambient RNA and nuclei QC before annotation. Use design-deseq2 for an unadjusted continuous pathology slope. Use pseudobulk-treat for a minimum slope adjusted for batch and a numeric covariate. Donor influence diagnostics remain open. Cross-sectional severity is distinct from elapsed time within a person. |
| Visium v1 · [Seurat serial mouse brain sections](https://github.com/satijalab/seurat/blob/master/vignettes/spatial_vignette.Rmd) | Which genes and domains map to anatomy across anterior and posterior sections? | Use spatial gene scores and BANKSY per section. Keep coordinate frames separate. Add registration, region summaries and reference-based deconvolution for mixed spots. A fraction of spots assigned to a domain measures spatial coverage. |
| Visium HD · [Seurat mouse brain and intestine](https://github.com/satijalab/seurat/blob/master/vignettes/visiumhd_analysis_vignette.Rmd) | Does a fine tissue structure persist when 2 µm bins are pooled at 8 or 16 µm? | Use visium-hd-resolution for two-assay depth and detection checks. Use visium-hd-sketch for clustering and full-bin projection at a selected resolution. Record assay, bin size, mask and scale. Multiple resolutions of the same section are dependent views. Count segmented cells separately from bins. |
| Xenium · [Seurat mouse brain](https://github.com/satijalab/seurat/blob/master/vignettes/spatial_vignette_2.Rmd) and [Janesick et al., Nature Communications](https://doi.org/10.1038/s41467-023-43458-x) | Which cell types share neighborhoods? How do targeted in situ measurements align with broader breast tissue profiles? | Use spatial niches on annotated Seurat objects. Use xenium-qc, spatial-enrichment and niche-abundance on saved objects. Use xenium-controls for a single cell feature HDF5 matrix. Use the [Xenium preparation script](../trusted-methods/README.md#xenium-cell-coordinates-and-areas) to retain cell coordinates and areas. Panel harmonization and boundary import remain open. Preserve section IDs across modalities. Genes outside the panel are unmeasured. |

## Choose the comparison before the script

| Design | Analysis and checks |
| --- | --- |
| One specimen or one specimen per arm | Report QC, markers, maps, fractions and exploratory effects. With no within-arm biological replication, avoid population-level condition tests. |
| Independent samples in two or more groups | Use `abundance-propeller` for a two-group test or omnibus ANOVA. Use `pseudobulk-de` for a specified two-group expression contrast. Identify confounding with batch and predeclare contrasts and the multiplicity family. |
| Two samples per donor, one in each condition | Use `paired-abundance` below. For expression, set the donor column in `pseudobulk-de` and check which pairs survive the cell-count filter in each type. |
| Three or more groups or complete visits | Use pseudobulk-lrt to test the whole group term within one population. Choose independent replicates with optional batch or one complete set of samples per donor. Inspect dispersion and follow up with prespecified contrasts. |
| Repeated visits, missing pairs, several regions per person | Use longitudinal-voom for linear time effects with optional batch adjustment, and niche-abundance for nested field composition and spatial-cross-l for paired or independent donor co-localization. More general regional models remain open. Preserve nesting, report missingness and separate technical replicates from biological samples. |
| Two arms with repeated visits | Use `timecourse-interaction` for a joint difference in changes from the earliest shared time. Provide complete numeric visits per donor, one fixed arm per donor and one sample per visit. For missing visits, `longitudinal-voom` addresses a different question about a common linear trend. |
| Independent numeric predictor | Use `abundance-trend` for relative cell-type changes and `design-deseq2` for a continuous expression slope. Record units and use independent specimens. |
| Treatment by genotype or dose series | Use design-deseq2 for a two-by-two interaction or simple continuous slope. Check design rank, coefficient direction and uncertainty. Comparing two lists of significant genes cannot test an interaction. See the [speckle complex designs](https://github.com/phipsonlab/speckle/blob/3fe9cf41f9c713ad1770510df6db0e1625c3fa09/vignettes/speckle.Rmd#L442-L630). |

For all designs, document exclusions, denominators, library versions and seeds. [Squair et al., Nature Communications](https://doi.org/10.1038/s41467-021-25960-2) motivates retaining biological replication in differential expression.

## First addition — paired cell-type proportions

The library already supports a donor block for expression. Its original composition method has no pairing parameter. The new single-step workflow fills that gap with the existing limma installation.

1. Run `npm run trusted-workflows:build` and import `trusted-methods/dist/paired-abundance-1.0.0.pipeline.json` under **Pipelines → Import workflow**. Agent runs use the project's approved trusted release.
2. Select a saved annotated analysis. Defaults are `cell_type`, `sample_id`, `condition` and `donor`. For example, donor D1 has samples D1-pre and D1-post with conditions control and treated. Use unique sample IDs across donors. Combine technical captures appropriately before running. Select exactly two conditions.
3. Verify the per-sample denominators and zero counts. Every retained cell contributes to its sample total. A prior lineage subset changes the denominator. For imaging, use comparable sampled areas and segmented cells. Never pass spots or bins as cells.
4. Read the means as fractions. A change from 0.10 to 0.15 gives +5 percentage points. Each donor has equal weight. Relative changes can arise from loss of another population, sampling, dissociation or segmentation. Absolute abundance needs independent counts or area normalization.

Following [Phipson et al., Bioinformatics](https://doi.org/10.1093/bioinformatics/btac582) and the [paired-design tutorial](https://github.com/phipsonlab/speckle/blob/3fe9cf41f9c713ad1770510df6db0e1625c3fa09/vignettes/speckle.Rmd#L386-L467), fit arcsine square-root fractions to condition and categorical donor. Test the condition coefficient with limma empirical Bayes moderation. The workflow uses ordinary moderation, computes the transform directly, and reports BH adjustments across all observed types. Constant paired differences have no test. Three pairs is a software minimum chosen here, not a power guarantee. Inspect rare types and small sample totals before interpreting results.

To check the implementation, run `npm run test:r-paired-abundance` with R and limma installed. The synthetic fixture checks the blocked fit against an equivalent model on within-donor differences, including reversed contrasts, absent types, constant differences and invalid pairing. It uses a metadata accessor fixture and does not exercise the sandbox or reproduce a published cohort.

## Method choices and remaining gaps

1. **[Milo](https://doi.org/10.1038/s41587-021-01033-z)** tests abundance in overlapping expression-graph neighborhoods. Use it for gradients hidden by broad cluster labels. Preserve sample counts, graph settings and neighborhood-weighted multiple testing. These neighborhoods describe transcriptional similarity, distinct from physical proximity.
2. **[NicheNet](https://github.com/saeyslab/nichenetr)** ranks ligands by how well prior ligand-to-target relationships explain a receiver gene program. The existing [CellChat](https://github.com/sqjin/CellChat) workflow summarizes inferred ligand–receptor networks by sender, receiver and pathway within one context. [MultiNicheNet](https://github.com/saeyslab/multinichenetr) prioritizes differential communication across replicated conditions. Require species-matched, versioned offline priors, explicit sender and receiver labels, a measured gene background and panel coverage checks. Treat rankings as hypotheses. Targeted panels may omit most targets.
3. **[RCTD](https://doi.org/10.1038/s41587-021-00830-w)** uses a labeled reference to estimate cell mixtures in spatial data. BANKSY instead clusters locations with neighborhood information. Use spatial-rctd with disjoint spatial and labeled reference assays in one saved object. Check shared markers and validate with held-out mixtures. Separate reference files remain unsupported.

Milo and descriptive comparative CellChat are available. Check [method coverage](method-coverage.md) for offline reference requirements, supported designs and outstanding work.
