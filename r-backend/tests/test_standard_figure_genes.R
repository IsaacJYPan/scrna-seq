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
