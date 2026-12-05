# Comparing resolutions (lib/clusterSweep.R) clusters a copy of the object at
# each resolution and reports how clusters split, without touching the input.
#
# Usage: Rscript r-backend/tests/test_cluster_sweep.R
suppressPackageStartupMessages(library(Seurat))

script_dir <- local({
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE))
  if (length(file_arg)) dirname(normalizePath(file_arg)) else file.path(getwd(), "r-backend", "tests")
})
source(file.path(normalizePath(file.path(script_dir, "..", "lib")), "clusterSweep.R"))
check <- function(ok, what) if (!isTRUE(ok)) stop("FAILED: ", what) else cat("ok -", what, "\n")

check(identical(parse_sweep_resolutions(""), c(0.2, 0.4, 0.6, 0.8, 1.2, 1.6)), "default resolutions")
check(identical(parse_sweep_resolutions("1.2, 0.4,0.4"), c(0.4, 1.2)), "resolutions are sorted and deduplicated")
for (bad in c("abc", "0.5", "0,1", "0.1,9", paste(seq(0.1, 1, 0.1), collapse = ","))) {
  check(inherits(tryCatch(parse_sweep_resolutions(bad, 5), error = identity), "error"), sprintf("rejects '%s'", bad))
}

obj <- suppressWarnings(SeuratObject::pbmc_small)
before <- obj$RNA_snn_res.1
sweep <- cluster_resolution_sweep(obj, c(0.4, 1.2, 3), dims = 10, k_param = 10, seed = 7)
check(length(sweep$resolutions) == 3L, "one level per resolution")
counts <- vapply(sweep$resolutions, `[[`, 1L, "n_clusters")
check(all(diff(counts) >= 0), "higher resolutions give at least as many clusters")
check(all(vapply(sweep$resolutions, function(level) sum(vapply(level$clusters, `[[`, 1L, "cells")), 1L) == ncol(obj)),
      "every cell is counted at every resolution")
check(length(sweep$flows) == 2L && all(vapply(sweep$flows[[1]]$links, `[[`, 1L, "cells") >= 5L), "flows link neighbouring resolutions")
check(identical(obj$RNA_snn_res.1, before) && !("RNA_snn_res.0.4" %in% colnames(obj[[]])), "the input object is unchanged")
again <- cluster_resolution_sweep(obj, c(0.4, 1.2, 3), dims = 10, k_param = 10, seed = 7)
check(identical(again$resolutions, sweep$resolutions), "the same seed gives the same clusters")
check(is.null(sweep$assignments), "per-cell assignments are left out unless asked for")
with_cells <- cluster_resolution_sweep(obj, c(0.4, 1.2), dims = 10, k_param = 10, seed = 7, assignments_out = TRUE)
check(length(with_cells$assignments) == 2L && length(with_cells$assignments[[1]]) == ncol(obj),
      "assignments_out returns one cluster per cell at each resolution")
