#!/usr/bin/env Rscript
# Exercise the actual handler with synthetic spatial counts. Stub the bundle
# reader, image list and storage boundary so no tissue image or server is needed.
suppressMessages(library(SeuratObject))
source("r-backend/lib/seuratPipelineCore.R")
lines <- readLines("r-backend/plumber.R")
start <- match("#* @post /object/spatial-seurat-pipeline", lines)
handler <- eval(parse(text = lines[(start + 1):length(lines)], n = 1L)[[1]])

is_scalar_string <- function(x) is.character(x) && length(x) == 1L && nzchar(x)
validate_completion_receipt_binding <- function(...) NULL
atomic_write_completion_receipt <- function(binding, result) stopifnot(result$checkpoint$saved)
resolve_internal_storage_key <- function(key, ...) key
atomic_save_rds <- saveRDS
file_sha256 <- function(path) digest::digest(file = path, algo = "sha256")
classify_seurat_pipeline_error <- function(e) "test"
extract_classic_visium_bundle <- function(...) list(root = tempfile(), data_dir = tempdir())
Images <- function(...) "slice1"
Load10X_Spatial <- function(...) {
  counts <- matrix(c(0,1,0, 1,2,0, 2,3,1, 4,5,2), nrow = 3,
                   dimnames = list(paste0("gene", 1:3), paste0("spot", 1:4)))
  CreateSeuratObject(counts, assay = "Spatial", min.features = 0)
}
NormalizeData <- function(...) stop("Preview must stop before normalization")
output <- tempfile()
response <- handler(list(body = list(
  params = list(stopAfter = "qc", applyQcFilter = FALSE, minCells = 0, minFeatures = 0),
  dataset_file_type = "visium_zip", dataset_storage_key = "r-backend/plumber.R",
  storage_key = output
)), new.env())
stopifnot(isTRUE(response$ok), response$summary$completed_stage == "qc",
          response$summary$n_cells == 4, is.null(response$summary$n_clusters),
          !response$summary$percent_mt_available)
section <- response$summary$diagnostics$sample_qc[[1]]
stopifnot(section$counts$median == 4.5, section$genes$median == 2.5,
          is.null(section$mitochondrial), ncol(readRDS(output)$global) == 4)
unlink(output)
sections <- spatial_qc_sections(data.frame(
  sample = c("Left", "Right", "Left", "Right"), nCount_Spatial = 1:4,
  nFeature_Spatial = 5:8, percent.mt = c(1, 10, 3, 20)
), TRUE)
stopifnot(length(sections) == 2, sections[[1]]$mitochondrial$median == 2,
          sections[[2]]$sample == "Right", sections[[2]]$mitochondrial$median == 15)
cat("Spatial QC preview passed\n")
