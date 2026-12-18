# Condition pseudobulk must aggregate raw counts, never a normalized or
# SCTransform-corrected assay, whatever the object's default assay is.
#
# Usage: Rscript r-backend/tests/test_condition_pseudobulk_counts.R
suppressPackageStartupMessages({
  library(Seurat)
  library(Matrix)
})

script_dir <- local({
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE))
  if (length(file_arg)) dirname(normalizePath(file_arg)) else file.path(getwd(), "r-backend", "tests")
})
lib_dir <- normalizePath(file.path(script_dir, "..", "lib"))
source(file.path(lib_dir, "storage.R"))
source(file.path(lib_dir, "conditionComparison.R"))

failures <- 0L
check <- function(desc, ok) {
  if (isTRUE(ok)) {
    cat("PASS:", desc, "\n")
  } else {
    cat("FAIL:", desc, "\n")
    failures <<- failures + 1L
  }
}
expect_error_matching <- function(desc, expr, pattern) {
  message <- tryCatch({
    force(expr)
    NA_character_
  }, error = function(e) conditionMessage(e))
  check(desc, !is.na(message) && grepl(pattern, message))
}

set.seed(11)
n_genes <- 300L
samples <- data.frame(
  sample_id = paste0("S", 1:8),
  condition = rep(c("denominator", "numerator"), each = 4L),
  stringsAsFactors = FALSE
)
cells_per_unit <- 30L
cell_meta <- do.call(rbind, lapply(seq_len(nrow(samples)), function(i) {
  data.frame(
    sample = samples$sample_id[i],
    cell_type = rep(c("T", "B"), each = cells_per_unit),
    stringsAsFactors = FALSE
  )
}))
n_cells <- nrow(cell_meta)
means <- rgamma(n_genes, shape = 2, rate = 0.5)
raw <- matrix(rpois(n_genes * n_cells, lambda = rep(means, n_cells)), nrow = n_genes)
rownames(raw) <- paste0("Gene", seq_len(n_genes))
colnames(raw) <- paste0("Cell", seq_len(n_cells))
rownames(cell_meta) <- colnames(raw)

obj <- CreateSeuratObject(counts = as(raw, "dgCMatrix"), meta.data = cell_meta)

design <- list(
  unit_of_replication = "sample",
  paired = FALSE,
  model_formula = "~ condition",
  cell_type_column = "cell_type",
  samples = lapply(seq_len(nrow(samples)), function(i) list(
    sample_id = samples$sample_id[i],
    condition = samples$condition[i],
    donor_code = paste0("D", i),
    unit_id = samples$sample_id[i],
    cell_metadata_column = "sample",
    cell_metadata_value = samples$sample_id[i]
  ))
)

reference <- run_condition_pseudobulk_de(obj, design)
check("reference run reports the RNA count assay", identical(reference$summary$count_assay, "RNA"))

# An SCT-like default assay: corrected, still integer-valued counts that differ
# from the raw counts. Pseudobulk must ignore it.
corrected <- raw
corrected[corrected > 0] <- pmax(1L, round(corrected[corrected > 0] / 2))
sct_obj <- obj
sct_obj[["SCT"]] <- CreateAssayObject(counts = as(corrected, "dgCMatrix"))
DefaultAssay(sct_obj) <- "SCT"

selected <- condition_raw_count_matrix(sct_obj)
check("SCT default assay still selects RNA", identical(selected$assay, "RNA"))
check(
  "selected matrix equals the RNA counts",
  identical(as.matrix(selected$counts), as.matrix(LayerData(obj, assay = "RNA", layer = "counts")))
)

# The preview lists well-expressed genes before very lowly expressed ones.
top_cpm <- vapply(reference$summary$top_results, function(row) row$log_cpm, numeric(1))
low <- !is.finite(top_cpm) | top_cpm < TOP_RESULT_MIN_LOG_CPM
check("top results carry average expression", length(top_cpm) > 0 && all(is.finite(top_cpm)))
check("well-expressed genes come first in the preview", !any(diff(as.integer(low)) < 0))
sct_result <- run_condition_pseudobulk_de(sct_obj, design)
check("SCT-default run reports the RNA count assay", identical(sct_result$summary$count_assay, "RNA"))
check(
  "SCT-default run gives the same statistics as the RNA-default run",
  isTRUE(all.equal(sct_result$table, reference$table))
)

# Split RNA layers (Seurat v5) are joined before aggregation.
split_obj <- obj
split_obj[["RNA"]] <- split(split_obj[["RNA"]], f = split_obj$sample)
split_selected <- condition_raw_count_matrix(split_obj)
joined <- as.matrix(split_selected$counts)[, colnames(raw)]
check("split layers are joined into one count matrix", identical(joined, as.matrix(as(raw, "dgCMatrix"))))

# Non-integer counts are refused instead of being treated as counts.
fractional <- obj
fractional_counts <- as(raw, "dgCMatrix")
fractional_counts@x <- fractional_counts@x + 0.25
fractional[["RNA"]] <- CreateAssayObject(counts = fractional_counts)
expect_error_matching(
  "non-integer counts are refused",
  run_condition_pseudobulk_de(fractional, design),
  "non-negative integer"
)

no_raw <- CreateSeuratObject(counts = as(raw, "dgCMatrix"), assay = "SCT", meta.data = cell_meta)
expect_error_matching(
  "an object without an RNA or Spatial assay is refused",
  run_condition_pseudobulk_de(no_raw, design),
  "raw-count"
)

# Batch adjustment: each batch holds both conditions; the design names it in
# the formula and on every sample, and the fit uses ~ batch + condition.
batched <- design
batched$model_formula <- "~ batch + condition"
batched$samples <- lapply(seq_along(design$samples), function(i) {
  c(design$samples[[i]], list(batch = if (i %% 2L) "B1" else "B2"))
})
parsed_batched <- normalize_condition_pseudobulk_design(batched)
check("batch formula is accepted with a batch on every sample", isTRUE(parsed_batched$by_batch))
batch_result <- run_condition_pseudobulk_de(obj, parsed_batched)
check("batch-adjusted run tests both cell types", identical(batch_result$summary$tested_cell_type_count, 2L))
check("batch-adjusted run reports its formula", identical(batch_result$summary$model_formula, "~ batch + condition"))
expect_error_matching(
  "a batch formula without sample batches is refused",
  normalize_condition_pseudobulk_design(within(batched, samples <- design$samples)),
  "Invalid condition model"
)
expect_error_matching(
  "batches without the formula are refused",
  normalize_condition_pseudobulk_design(within(batched, model_formula <- "~ condition")),
  "Invalid condition model"
)

# Overall test: three conditions at once, with one gene changed only in the
# third condition. The joint F-test finds it; log_fc is its change from the
# reference.
three <- design
three$test <- "overall"
three$samples <- lapply(seq_along(design$samples), function(i) {
  sample <- design$samples[[i]]
  sample$condition <- c("reference", "level_1", "level_2", "reference", "level_1", "level_2", "level_1", "level_2")[i]
  sample
})
parsed_three <- normalize_condition_pseudobulk_design(three)
check("an overall design with three conditions is parsed", isTRUE(parsed_three$overall))
check("overall design keeps reference first", identical(parsed_three$levels, c("reference", "level_1", "level_2")))
shifted <- raw
level2_cells <- which(cell_meta$sample %in% c("S3", "S6", "S8"))
shifted["Gene1", level2_cells] <- shifted["Gene1", level2_cells] * 8L + 20L
obj3 <- CreateSeuratObject(counts = as(shifted, "dgCMatrix"), meta.data = cell_meta)
overall_result <- run_condition_pseudobulk_de(obj3, parsed_three)
check("overall run reports its method", identical(overall_result$summary$method, "edgeR QL pseudobulk, overall test"))
check("overall run tests both cell types", identical(overall_result$summary$tested_cell_type_count, 2L))
gene1 <- overall_result$table[overall_result$table$gene == "Gene1", , drop = FALSE]
check("overall test finds the gene changed in one condition", all(gene1$fdr < 0.05))
check("overall log_fc is the change from the reference", all(gene1$log_fc > 2))
check("overall summary keeps the receipt keys", identical(sort(names(overall_result$summary)), sort(names(reference$summary))))
expect_error_matching(
  "an overall test with only two conditions is refused",
  normalize_condition_pseudobulk_design(within(three, samples <- lapply(samples, function(s) {
    if (s$condition == "level_2") s$condition <- "level_1"
    s
  }))),
  "Invalid condition sample map"
)
expect_error_matching(
  "pairwise labels are refused in an overall test",
  normalize_condition_pseudobulk_design(within(three, samples <- design$samples)),
  "Invalid condition sample map"
)

# A cell type that some samples barely have is skipped, and the summary says
# why: the cutoff and each sample short of it, named by its sample value.
sparse_meta <- cell_meta
# S1 and S2 lose all their B cells and S3 keeps 10, so only one control
# sample has 20 or more.
b_cells <- function(id) which(sparse_meta$sample == id & sparse_meta$cell_type == "B")
keep <- setdiff(seq_len(nrow(sparse_meta)), c(b_cells("S1"), b_cells("S2"), b_cells("S3")[-(1:10)]))
sparse_obj <- CreateSeuratObject(counts = as(raw[, keep], "dgCMatrix"), meta.data = cell_meta[keep, , drop = FALSE])
sparse_result <- run_condition_pseudobulk_de(sparse_obj, design)
details <- sparse_result$summary$skipped_details
check("the sparse cell type is skipped", identical(unlist(sparse_result$summary$skipped_cell_types), "B"))
check("the skip reason is too few cells", length(details) == 1L && identical(details[[1]]$reason, "few_cells"))
short <- details[[1]]$short_units
short_names <- vapply(short, `[[`, character(1), "unit")
check("samples short of cells are named by their sample value", setequal(short_names, c("S1", "S2", "S3")))
check("short samples carry their cell counts", identical(setNames(vapply(short, `[[`, integer(1), "cells"), short_names)[c("S1", "S2", "S3")], c(S1 = 0L, S2 = 0L, S3 = 10L)))
check("the cutoff is reported", identical(sparse_result$summary$min_cells_per_unit, 20L))
check("a tested cell type has no skip entry", length(reference$summary$skipped_details) == 0L)

if (failures > 0L) {
  cat(failures, "check(s) failed\n")
  quit(status = 1L)
}
cat("All condition pseudobulk count checks passed\n")
