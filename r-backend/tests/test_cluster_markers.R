# The cluster marker steps (lib/clusterMarkers.R) give the same table and
# preview as the endpoint did before they moved out of plumber.R.
#
# Usage: Rscript r-backend/tests/test_cluster_markers.R
suppressPackageStartupMessages({
  library(Seurat)
  library(dplyr)
})

script_dir <- local({
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE))
  if (length(file_arg)) dirname(normalizePath(file_arg)) else file.path(getwd(), "r-backend", "tests")
})
source(file.path(normalizePath(file.path(script_dir, "..", "lib")), "clusterMarkers.R"))

obj <- suppressWarnings(SeuratObject::pbmc_small)
obj$seurat_clusters <- Idents(obj)
check <- function(ok, what) if (!isTRUE(ok)) stop("FAILED: ", what) else cat("ok -", what, "\n")

params <- cluster_markers_params(list(minPct = 0.1, logfcThreshold = 0.25, topMarkersPerCluster = 5, assay = "BAD"))
check(identical(params$assay, "RNA") && identical(params$top_n, 5L), "settings are clamped to allowlists")

found <- suppressWarnings(find_cluster_markers(obj, params))
reference <- suppressWarnings(FindAllMarkers(obj, assay = "RNA", only.pos = TRUE, min.pct = 0.1, logfc.threshold = 0.25,
  test.use = "wilcox", max.cells.per.ident = Inf, random.seed = 1, verbose = FALSE))
check(identical(found$markers$gene, reference$gene) && isTRUE(all.equal(found$markers$p_val, reference$p_val)),
      "marker table matches FindAllMarkers")

summary <- cluster_markers_summary(found$markers, params, found$assay)
# The preview as the endpoint built it with dplyr before the move.
old <- as.data.frame(found$markers) %>% group_by(cluster) %>% arrange(desc(avg_log2FC), .by_group = TRUE) %>%
  slice_head(n = min(5L, floor(256 / length(unique(found$markers$cluster))))) %>% mutate(rank = row_number()) %>% ungroup()
check(identical(vapply(summary$top_markers, `[[`, "", "gene"), as.character(old$gene)), "preview genes and order are unchanged")
check(identical(vapply(summary$top_markers, `[[`, 1L, "rank"), as.integer(old$rank)), "preview ranks are unchanged")
check(summary$n_markers_total == nrow(found$markers) && summary$n_groups == length(unique(found$markers$cluster)), "summary counts")

one_group <- obj
one_group$seurat_clusters <- "A"
error <- tryCatch(find_cluster_markers(one_group, params), cluster_markers_input_error = function(e) e)
check(inherits(error, "cluster_markers_input_error"), "a single group is refused as an input error")
