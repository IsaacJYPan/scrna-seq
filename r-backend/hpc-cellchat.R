# Single-context CellChat candidate inference for cluster (Slurm) execution.
#
# Usage: Rscript hpc-cellchat.R <run_dir>
#   <run_dir>/params.json           validated CellChat settings (from the server)
#   <run_dir>/input/checkpoint.rds  the saved analysis the inference runs on
#   <run_dir>/output/               cellchat.csv and result.json are written here
#
# The server stages this script with lib/cellChatInference.R, the same analysis
# code the R service runs for the "cellchat-infer" release. Input problems the
# library reports (too few cells per group, no usable assay, ...) are written to
# result.json as { ok: false, code } so the job shows the same message it would
# on the R service.

args <- commandArgs(trailingOnly = TRUE)
if (length(args) != 1L) stop("Usage: Rscript hpc-cellchat.R <run_dir>")
run_dir <- normalizePath(args[[1L]], mustWork = TRUE)
script_dir <- dirname(normalizePath(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[[1L]])))

suppressPackageStartupMessages({
  library(Seurat)
  library(jsonlite)
})
source(file.path(script_dir, "lib", "cellChatInference.R"))

output_dir <- file.path(run_dir, "output")
dir.create(output_dir, showWarnings = FALSE)
write_result <- function(result) {
  tmp <- file.path(output_dir, "result.json.tmp")
  writeLines(jsonlite::toJSON(result, auto_unbox = TRUE, null = "null", digits = NA), tmp)
  invisible(file.rename(tmp, file.path(output_dir, "result.json")))
}

params <- normalize_cellchat_inference_params(
  jsonlite::fromJSON(file.path(run_dir, "params.json"), simplifyVector = FALSE)
)
bundle <- readRDS(file.path(run_dir, "input", "checkpoint.rds"))
obj <- if (inherits(bundle, "Seurat")) bundle else if (is.list(bundle) && inherits(bundle$global, "Seurat")) bundle$global else NULL
if (is.null(obj)) stop("The saved analysis is not a Seurat object.")

analysis <- tryCatch(
  run_cellchat_inference_analysis(obj, params),
  cellchat_inference_input_error = function(e) {
    structure(list(code = cellchat_inference_safe_string(e$code, 64L)), class = "cellchat_input_problem")
  }
)
if (inherits(analysis, "cellchat_input_problem")) {
  write_result(list(ok = FALSE, code = analysis$code))
} else {
  table_path <- file.path(output_dir, "cellchat.csv")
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
