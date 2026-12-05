# Replicate-aware condition comparison (edgeR pseudobulk) for cluster (Slurm)
# execution.
#
# Usage: Rscript hpc-condition.R <run_dir>
#   <run_dir>/params.json           the server-resolved contrast design
#   <run_dir>/input/checkpoint.rds  the saved analysis the comparison runs on
#   <run_dir>/output/               condition.csv and result.json are written here
#
# The server stages this script with lib/conditionComparison.R, the same
# analysis code the R service runs for the "condition-pseudobulk" release.
# A design whose columns the saved analysis lacks is reported in result.json
# with code CONDITION_METADATA_ABSENT instead of failing the cluster job.

args <- commandArgs(trailingOnly = TRUE)
if (length(args) != 1L) stop("Usage: Rscript hpc-condition.R <run_dir>")
run_dir <- normalizePath(args[[1L]], mustWork = TRUE)
script_dir <- dirname(normalizePath(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[[1L]])))

suppressPackageStartupMessages({
  library(Seurat)
  library(jsonlite)
})
# The design checks use this storage.R helper, which is not staged.
is_scalar_string <- function(value, allow_null = FALSE) {
  if (is.null(value)) return(isTRUE(allow_null))
  is.character(value) && length(value) == 1 && !is.na(value) && nchar(value, type = "bytes") > 0
}
source(file.path(script_dir, "lib", "conditionComparison.R"))

output_dir <- file.path(run_dir, "output")
dir.create(output_dir, showWarnings = FALSE)
write_result <- function(result) {
  tmp <- file.path(output_dir, "result.json.tmp")
  writeLines(jsonlite::toJSON(result, auto_unbox = TRUE, null = "null", digits = NA), tmp)
  invisible(file.rename(tmp, file.path(output_dir, "result.json")))
}

design <- normalize_condition_pseudobulk_design(
  jsonlite::fromJSON(file.path(run_dir, "params.json"), simplifyVector = FALSE)
)
bundle <- readRDS(file.path(run_dir, "input", "checkpoint.rds"))
obj <- if (inherits(bundle, "Seurat")) bundle else if (is.list(bundle) && inherits(bundle$global, "Seurat")) bundle$global else NULL
if (is.null(obj)) stop("The saved analysis is not a Seurat object.")

analysis <- tryCatch(run_condition_pseudobulk_de(obj, design), condition_metadata_absent = function(e) NULL)
if (is.null(analysis)) {
  write_result(list(ok = FALSE, code = "CONDITION_METADATA_ABSENT"))
} else {
  table_path <- file.path(output_dir, "condition.csv")
  utils::write.csv(analysis$table, table_path, row.names = FALSE)
  write_result(list(
    ok = TRUE,
    summary = analysis$summary,
    result = list(
      saved = TRUE,
      checksum_sha256 = digest::digest(file = table_path, algo = "sha256"),
      size_bytes = as.numeric(file.info(table_path)$size),
      n_rows = nrow(analysis$table)
    )
  ))
}
cat("CAIRN_RUNNER_DONE\n")
