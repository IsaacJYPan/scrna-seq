# Standard figure recipes draw the genes a study or agent asked for, report the
# ones the dataset lacks, and fall back to top variable genes when none are set.
#
# Usage: Rscript r-backend/tests/test_standard_figure_genes.R
suppressPackageStartupMessages({
  library(Seurat)
  library(ggplot2)
})

script_dir <- local({
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE))
  if (length(file_arg)) dirname(normalizePath(file_arg)) else file.path(getwd(), "r-backend", "tests")
})
source(file.path(normalizePath(file.path(script_dir, "..", "lib")), "standardFigures.R"))

obj <- suppressWarnings(SeuratObject::pbmc_small)
check <- function(ok, what) if (!isTRUE(ok)) stop("FAILED: ", what) else cat("ok -", what, "\n")

requested <- suppressWarnings(standard_study_figure(obj, "figure_dot", "CD3E,MS4A1,NOTAGENE"))$figureBundle
check(identical(unlist(requested$features), c("CD3E", "MS4A1")), "dot plot draws the requested genes in order")
check(identical(requested$scientificSummary$geneSource, "requested"), "summary says the genes were requested")
check(identical(unlist(requested$scientificSummary$missingFeatures), "NOTAGENE"), "summary lists genes the dataset lacks")

fallback <- suppressWarnings(standard_study_figure(obj, "figure_dot", NULL))$figureBundle
check(length(fallback$features) == 8L && fallback$scientificSummary$geneSource == "top_variable",
      "without a gene list the dot plot uses 8 top variable genes")

none <- tryCatch(standard_study_figure(obj, "figure_dot", "NOPE1,NOPE2"), error = conditionMessage)
check(identical(none, "None of the requested genes are in this dataset"), "no matching genes is a clear error")

no_tissue <- tryCatch(standard_study_figure(obj, "figure_spatial", NULL), error = conditionMessage)
check(identical(no_tissue, "This analysis has no tissue images"), "a tissue map of a result without sections is a clear error")
check(identical(standard_qc_columns(obj), c("nCount_RNA", "nFeature_RNA")), "QC violins use the RNA count columns that exist")
spatial_meta <- obj
spatial_meta$nCount_Spatial <- spatial_meta$nCount_RNA
spatial_meta$nFeature_Spatial <- spatial_meta$nFeature_RNA
spatial_meta$percent.mt <- 1
spatial_meta[["Spatial"]] <- spatial_meta[["RNA"]]
DefaultAssay(spatial_meta) <- "Spatial"
check(identical(standard_qc_columns(spatial_meta), c("nCount_Spatial", "nFeature_Spatial", "percent.mt")),
      "QC violins on a spatial result use its Spatial count columns")
