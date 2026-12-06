---
name: cairn-analysis
description: How to analyse a single-cell or spatial dataset in Cairn by hand, meticulously. Use before any analysis through the Cairn MCP tools or CLI: it covers resolution sweeps, sub-clustering to test whether each population is homogeneous, gene-by-gene review with the biology in mind, and turning odd observations into hypotheses that get tested.
---

# Analysing a dataset in Cairn

A pipeline run is where an analysis starts, not where it ends. The pipeline
gives you one clustering at one resolution and a table of top markers. The
populations in the tissue are not obliged to line up with that clustering.
Your job is to find out what is actually there, which takes many small,
manual looks at the data. Expect to spend most of your runs after the
pipeline has finished.

This is exploratory work. It runs on observation and intuition, not proof.
Notice things, guess boldly at what they mean, and then check. An
observation filed as "plausibly nothing" is a lead you dropped. Write it
down as a hypothesis and test it.

## 0. Before you run anything

- `get_context`, then `list_verified_code` and `list_studies`. Know which
  trusted methods you can call: subset-cells, recluster-integrate,
  module-score, gene-figures, characterize-groups, doublets-scdblfinder,
  ambient-decontx, annotate-singler, pseudobulk-de, abundance-propeller and
  the others listed.
- Read the study design: which samples, conditions, donors and batches.
  Note whether the same donors appear in more than one condition (a paired
  design) and use that in every comparison.
- Write down what tissue this is and which lineages you expect, including
  rare ones. Absence of an expected lineage is a result you will have to
  explain.

## 1. Quality first, per sample

- Look at genes, counts and mitochondrial fraction per sample before you
  trust any threshold (`query_analysis` with `metadata_distribution`).
  Thresholds that suit one sample can cut a real population out of another.
- Run doublet detection and look at where the doublets land. A cluster made
  mostly of doublets is not a cell type.
- Check ambient RNA: highly specific genes (immunoglobulins, hemoglobin,
  strong lineage markers) showing up at low levels everywhere.

## 2. Many clusterings, side by side

Never settle for one resolution.

- Cluster at four or more resolutions (for example 0.2, 0.4, 0.8, 1.2, 1.6)
  and with at least one other setting for the number of PCs or neighbours.
  `query_analysis` with recipe `resolution_sweep` does this on a copy in one
  call (set `dims` for the PC count, and `groupBy` to see how your current
  labels spread over each clustering).
- For each population, trace what happens to it across the sweep: stable,
  splits (into what?), or merges (with what?). A split that appears at a
  higher resolution and carries distinct, meaningful genes is a candidate
  subtype. A split that tracks one sample, cell quality or cell cycle is
  probably not.
- Choose labels per population. The right level for T cells is often not
  the right level for monocytes. It is fine for the final labels to come
  from different resolutions.
- Record each choice as a decision entry naming the runs you compared.

## 3. Sub-cluster everything you label

Global clustering is tuned to the big differences, so subtypes hide inside
it. For every labeled population with enough cells:

1. Subset it (subset-cells), re-normalize, find variable genes again and
   re-cluster (recluster-integrate), at a few resolutions.
2. Find markers between the parts.
3. Decide:
   - **Meaningfully different** (lineage factors, activation or
     exhaustion, cycling, interferon or stress response, a condition
     response, a distinct receptor or ligand repertoire): split the label,
     annotate the parts and look at them in each sample.
   - **Not meaningfully different** (differences only in counts,
     mitochondrial or ribosomal genes, one sample, or genes with no
     coherent theme): record that the population is treated as one, and
     why, with the marker table as evidence.
4. Repeat inside the parts if they look heterogeneous in turn. Stop when
   the remaining differences are noise, not when the first pass looks
   tidy.

Major compartments (immune, lymphoid, myeloid, stromal, endothelial,
epithelial, neural, tumor) always get their own re-clustering.

## 4. Review genes with the biology in mind

Top-marker lists are sorted by statistics, not by meaning. For each
population, look beyond the top ten:

- Lineage-defining transcription factors and surface markers. Do they
  agree with the label? What else is expressed that should not be?
- State programmes: activation, exhaustion, cytotoxicity, interferon
  response, heat-shock or dissociation stress, hypoxia, cycling.
- Signalling: cytokines, chemokines, receptors and ligands.
- Genes known to respond to the condition or perturbation in this study.
  For a treatment, list what the literature predicts and look for it
  population by population.

Use `query_analysis` with `feature_by_group` to see a gene by cluster and
by sample, and gene-figures or module-score for panels and signatures.
Look at the figures: `view_figure` and `read_sandbox_file` return images.
When a top marker does not fit the label, explain it as contamination,
doublets, ambient RNA, or a state the label misses. Do not ignore it.

## 5. Be aggressive with hypotheses

Every time something looks odd, such as a population present in one
condition only, a lineage marker where it should not be, a cluster with no
clear identity, an unexpected pathway, or a sample that behaves
differently:

1. Record an issue entry right away.
2. Propose one or more explanations, including the interesting biological
   one and the boring technical one. Record a prediction entry: "if this
   is X, then gene Y will be higher in Z and absent in W".
3. Run the check that would tell them apart.
4. Evaluate the prediction and close the issue with evidence.

Prefer a bold, testable claim over a vague caveat. If a short script could
check a caveat, run the script.

## 6. Comparisons between conditions

- Use replicate-aware comparisons (pseudobulk-de, with donors when the
  design is paired) for any claim about conditions. Cell-level p-values
  are descriptive only.
- Look at abundance changes (abundance-propeller) as well as expression
  changes.
- Check each finding in every sample: holds in all, most, or one?
- Say which cell types were not tested and why.

## 7. Record as you go

Every run gets an interpretation in the ledger before the next run: what
you saw, what it means biologically, the competing explanations, the
result that would separate them, and the next step. Annotation entries for
every label, with the markers and values behind it and the alternatives you
considered. Before writing the report, call `get_ledger_audit` and close the
gaps. Its checklist includes the resolution sweep, sub-clustering,
homogeneity, gene review and hypothesis items described above.

## Writing the report in layers

People read the report at the depth they need. Each section shows only its
first paragraph until the reader opens it, so:

- Open every section with one or two sentences that state the conclusion
  and how sure you are, as if it were the only thing read.
- Put the evidence after a blank line: tables, numbers, figures, the
  alternatives you ruled out and the caveats, with ledger citations.
- Make the first section an overview whose lead sums up the whole study.

## A quick self-check before you report

- Did I compare at least four resolutions and pick a level per population?
- Did I sub-cluster every labeled population and record whether it is
  homogeneous?
- For each population, did I look at transcription factors, state
  programmes and condition-responsive genes, not only the top markers?
- Is every odd observation either explained by a tested hypothesis or
  listed as an open question?
- Does every claim hold up per sample, and is every between-condition
  claim replicate-aware?
