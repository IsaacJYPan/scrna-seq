# Cluster marker genes for cluster (Slurm) execution.
#
# Usage: Rscript hpc-markers.R <run_dir>
#   <run_dir>/params.json           validated marker settings (from the server)
#   <run_dir>/input/checkpoint.rds  the saved analysis the markers are found in
#   <run_dir>/output/               markers.csv and result.json are written here
#
# The server stages this script with lib/clusterMarkers.R, the same analysis
# code the R service runs for the "seurat-markers" release.

args <- commandArgs(trailingOnly = TRUE)
if (length(args) != 1L) stop("Usage: Rscript hpc-markers.R <run_dir>")
run_dir <- normalizePath(args[[1L]], mustWork = TRUE)
script_dir <- dirname(normalizePath(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[[1L]])))

suppressPackageStartupMessages({
  library(Seurat)
  library(jsonlite)
})
source(file.path(script_dir, "lib", "clusterMarkers.R"))

params <- jsonlite::fromJSON(file.path(run_dir, "params.json"), simplifyVector = FALSE)
bundle <- readRDS(file.path(run_dir, "input", "checkpoint.rds"))
obj <- if (inherits(bundle, "Seurat")) bundle else if (is.list(bundle) && inherits(bundle$global, "Seurat")) bundle$global else NULL
if (is.null(obj)) stop("The saved analysis is not a Seurat object.")

marker_params <- cluster_markers_params(params)
found <- find_cluster_markers(obj, marker_params)
markers <- found$markers

output_dir <- file.path(run_dir, "output")
dir.create(output_dir, showWarnings = FALSE)
table_path <- file.path(output_dir, "markers.csv")
utils::write.csv(markers, table_path, row.names = FALSE)
checksum <- digest::digest(file = table_path, algo = "sha256")

result <- list(
  ok = TRUE,
  summary = cluster_markers_summary(markers, marker_params, found$assay),
  result = list(
    saved = TRUE,
    checksum_sha256 = checksum,
    size_bytes = as.numeric(file.info(table_path)$size),
    n_rows = nrow(markers)
  ),
  versions = list(
    seurat_version = as.character(utils::packageVersion("Seurat")),
    r_version = as.character(getRversion())
  )
)
tmp <- file.path(output_dir, "result.json.tmp")
writeLines(jsonlite::toJSON(result, auto_unbox = TRUE, null = "null", digits = NA), tmp)
invisible(file.rename(tmp, file.path(output_dir, "result.json")))
cat("CAIRN_RUNNER_DONE\n")
