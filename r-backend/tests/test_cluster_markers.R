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
# The preview: genes most of the group's cells make first, then by fold change.
old <- as.data.frame(found$markers) %>% mutate(rare = !(pct.1 >= 0.25 & p_val_adj < 0.05)) %>%
  group_by(cluster) %>% arrange(rare, desc(avg_log2FC), .by_group = TRUE) %>%
  slice_head(n = min(5L, floor(256 / length(unique(found$markers$cluster))))) %>% mutate(rank = row_number()) %>% ungroup()
check(identical(vapply(summary$top_markers, `[[`, "", "gene"), as.character(old$gene)), "preview puts genes most cells make first, then by fold change")
check(identical(vapply(summary$top_markers, `[[`, 1L, "rank"), as.integer(old$rank)), "preview ranks follow that order")
check(summary$n_markers_total == sum(found$markers$p_val_adj < 0.05) && summary$n_markers_total < nrow(found$markers) && summary$n_groups == length(unique(found$markers$cluster)), "summary counts")

one_group <- obj
one_group$seurat_clusters <- "A"
error <- tryCatch(find_cluster_markers(one_group, params), cluster_markers_input_error = function(e) e)
check(inherits(error, "cluster_markers_input_error"), "a single group is refused as an input error")

# Any categorical metadata column (a drawn tissue region here) can group cells;
# cells without a label are left out, and missing or numeric columns are refused.
regions <- obj
regions$region <- ifelse(seq_len(ncol(regions)) <= 30, "Edge", "Outside")
regions$region[1:3] <- NA
region_params <- cluster_markers_params(list(groupBy = "region", minPct = 0.1, topMarkersPerCluster = 5))
by_region <- suppressWarnings(find_cluster_markers(regions, region_params))
check(identical(sort(unique(as.character(by_region$markers$cluster))), c("Edge", "Outside")) &&
        identical(cluster_markers_summary(by_region$markers, region_params, by_region$assay)$group_by, "region"),
      "markers can be grouped by a metadata column")
for (bad in c("not_a_column", "nCount_RNA")) {
  error <- tryCatch(find_cluster_markers(regions, cluster_markers_params(list(groupBy = bad))), cluster_markers_input_error = function(e) e)
  check(inherits(error, "cluster_markers_input_error"), sprintf("group column '%s' is refused", bad))
}
check(identical(cluster_markers_params(list(groupBy = "x; rm"))$group_by, "seurat_clusters"), "unsafe column names fall back to clusters")
