# Average log2 counts per million below which a gene is listed after the rest
# in the result preview.
TOP_RESULT_MIN_LOG_CPM <- 1

normalize_condition_pseudobulk_design <- function(value) {
  samples_value <- if (is.list(value)) value$samples else NULL
  if (is.data.frame(samples_value)) {
    samples_value <- lapply(seq_len(nrow(samples_value)), function(index) {
      as.list(samples_value[index, , drop = FALSE])
    })
  }
  expected_design_fields <- c("unit_of_replication", "paired", "model_formula", "cell_type_column", "samples")
  # An overall test (every condition at once) carries test = "overall"; a
  # two-condition comparison carries no test field.
  overall <- is.list(value) && identical(value$test, "overall")
  if (overall) expected_design_fields <- c(expected_design_fields, "test")
  if (!is.list(value) || !setequal(names(value), expected_design_fields) ||
      !is_scalar_string(value$unit_of_replication) ||
      !(value$unit_of_replication %in% c("sample", "donor")) ||
      !is.logical(value$paired) || length(value$paired) != 1L || is.na(value$paired) ||
      !is_scalar_string(value$model_formula) ||
      !is_scalar_string(value$cell_type_column) ||
      !grepl("^[A-Za-z][A-Za-z0-9_.-]{0,63}$", value$cell_type_column) ||
      !is.list(samples_value) || length(samples_value) < 4L || length(samples_value) > 1000L) {
    stop("Invalid condition design.")
  }
  # The samples carry a batch exactly when the model adjusts for it.
  by_batch <- is.list(samples_value[[1]]) && "batch" %in% names(samples_value[[1]])
  expected_formula <- paste(
    "~", paste(c(if (isTRUE(value$paired)) "donor", if (by_batch) "batch", "condition"), collapse = " + ")
  )
  if (!identical(value$model_formula, expected_formula)) stop("Invalid condition model.")
  required <- c("sample_id", "condition", "donor_code", "unit_id",
                "cell_metadata_column", "cell_metadata_value", if (by_batch) "batch")
  samples <- lapply(samples_value, function(sample) {
    # A JSON null donor code arrives as NA when the samples were simplified
    # into a table; it means the same as no donor code.
    if (is.list(sample) && length(sample$donor_code) == 1L && is.atomic(sample$donor_code) &&
        is.na(sample$donor_code)) {
      sample["donor_code"] <- list(NULL)
    }
    if (!is.list(sample) || !setequal(names(sample), required) ||
        (by_batch && (!is_scalar_string(sample$batch) || !nzchar(sample$batch) ||
                      nchar(sample$batch, type = "bytes") > 200L)) ||
        !is_scalar_string(sample$sample_id) ||
        !is_scalar_string(sample$condition) ||
        !grepl(if (overall) "^(reference|level_[1-9][0-9]?)$" else "^(numerator|denominator)$", sample$condition) ||
        !is_scalar_string(sample$unit_id) ||
        !is_scalar_string(sample$cell_metadata_column) ||
        !grepl("^[A-Za-z][A-Za-z0-9_.-]{0,63}$", sample$cell_metadata_column) ||
        !is_scalar_string(sample$cell_metadata_value) ||
        nchar(sample$cell_metadata_value, type = "bytes") > 200L) stop("Invalid condition sample map.")
    if (!is.null(sample$donor_code) && !is_scalar_string(sample$donor_code)) {
      stop("Invalid donor code.")
    }
    sample
  })
  if (anyDuplicated(vapply(samples, `[[`, character(1), "sample_id"))) {
    stop("Duplicate condition sample.")
  }
  levels <- if (overall) {
    present <- unique(vapply(samples, `[[`, character(1), "condition"))
    others <- setdiff(present, "reference")
    others <- others[order(as.integer(sub("^level_", "", others)))]
    if (!("reference" %in% present) || length(others) < 2L) stop("Invalid condition sample map.")
    c("reference", others)
  } else c("denominator", "numerator")
  list(
    overall = overall,
    levels = levels,
    unit_of_replication = value$unit_of_replication,
    paired = isTRUE(value$paired),
    by_batch = by_batch,
    model_formula = expected_formula,
    cell_type_column = value$cell_type_column,
    samples = samples
  )
}

# Limit temporary dense allocations even for disk-backed counts.
validate_condition_counts <- function(counts, assay, block_size = 1000000L) {
  check <- function(values) {
    if (any(!is.finite(values)) || any(values < 0) || any(values != round(values))) {
      stop(sprintf("Pseudobulk requires non-negative integer counts; assay %s does not contain them.", assay))
    }
  }
  if (inherits(counts, "sparseMatrix") && "x" %in% slotNames(counts)) {
    # Implicit zeros already satisfy the count constraints.
    values <- counts@x
    for (start in seq_len(ceiling(length(values) / block_size))) {
      check(values[seq.int((start - 1) * block_size + 1, min(start * block_size, length(values)))])
    }
  } else {
    width <- max(1L, floor(block_size / nrow(counts)))
    for (start in seq.int(1L, ncol(counts), by = width)) {
      columns <- start:min(start + width - 1, ncol(counts))
      check(as.matrix(counts[, columns, drop = FALSE]))
    }
  }
  invisible(NULL)
}

# Pseudobulk models raw counts. Never read the default assay: after
# SCTransform it holds corrected counts, which edgeR must not treat as raw.
condition_raw_count_matrix <- function(input_obj) {
  assay <- intersect(c("RNA", "Spatial"), Seurat::Assays(input_obj))[1]
  if (is.na(assay)) stop("Pseudobulk requires a raw-count RNA or Spatial assay.")
  assay_obj <- input_obj[[assay]]
  if (inherits(assay_obj, "Assay5") &&
      length(SeuratObject::Layers(assay_obj, search = "counts")) > 1L) {
    assay_obj <- SeuratObject::JoinLayers(assay_obj, layers = "counts", new = "counts")
  }
  counts <- SeuratObject::LayerData(assay_obj, layer = "counts")
  if (is.null(counts) || !nrow(counts) || !ncol(counts)) stop("The raw-count assay has no counts layer.")
  counts <- counts[, colnames(input_obj), drop = FALSE]
  validate_condition_counts(counts, assay)
  list(assay = assay, counts = counts)
}

run_condition_pseudobulk_de <- function(input_obj, design) {
  if (!requireNamespace("edgeR", quietly = TRUE) || !requireNamespace("limma", quietly = TRUE)) {
    stop("Controlled pseudobulk packages are unavailable.")
  }
  if (is.null(design$levels)) design$levels <- c("denominator", "numerator")
  design$overall <- isTRUE(design$overall)
  metadata <- input_obj[[]]
  required_columns <- unique(c(
    design$cell_type_column,
    vapply(design$samples, `[[`, character(1), "cell_metadata_column")
  ))
  if (any(!required_columns %in% colnames(metadata))) {
    # A definite input problem (often the contrast points at a saved version
    # made before the labels were added), raised before any output is written.
    stop(structure(
      class = c("condition_metadata_absent", "error", "condition"),
      list(message = paste0("Required sample or cell-type metadata is absent: ",
                            paste(setdiff(required_columns, colnames(metadata)), collapse = ", ")),
           call = NULL)
    ))
  }

  assigned_sample <- rep(NA_character_, nrow(metadata))
  names(assigned_sample) <- rownames(metadata)
  for (sample in design$samples) {
    matched <- !is.na(metadata[[sample$cell_metadata_column]]) &
      as.character(metadata[[sample$cell_metadata_column]]) == sample$cell_metadata_value
    if (any(matched & !is.na(assigned_sample))) stop("A cell maps to more than one biological sample.")
    assigned_sample[matched] <- sample$sample_id
  }
  if (!any(!is.na(assigned_sample))) stop("No cells match the registered biological samples.")
  sample_lookup <- setNames(design$samples, vapply(design$samples, `[[`, character(1), "sample_id"))
  cell_type <- as.character(metadata[[design$cell_type_column]])
  valid <- !is.na(assigned_sample) & !is.na(cell_type) & nzchar(cell_type)
  if (!any(valid)) stop("No mapped cells have a usable cell-type label.")
  cell_types <- sort(unique(cell_type[valid]))
  if (length(cell_types) > 128L) stop("Cell-type cardinality exceeds the supported limit.")

  raw_counts <- condition_raw_count_matrix(input_obj)
  assay <- raw_counts$assay
  counts <- raw_counts$counts
  if (nrow(counts) > 100000L || ncol(counts) > 1000000L) stop("Pseudobulk input exceeds supported dimensions.")
  result_parts <- list()
  skipped <- character()
  # Why each cell type was skipped, with the units short of cells, so the
  # result can say what to change. Units are named by their donor code, or by
  # the sample's value in the sample column, never by internal ids.
  min_unit_cells <- 20L
  skip_details <- list()
  unit_label <- list()
  unit_condition_of <- list()
  for (sample in design$samples) {
    key <- paste(sample$condition, sample$unit_id, sep = "::")
    unit_label[[key]] <- if (!is.null(sample$donor_code) && identical(design$unit_of_replication, "donor")) {
      sample$donor_code
    } else sample$cell_metadata_value
    unit_condition_of[[key]] <- sample$condition
  }
  all_units <- names(unit_label)
  note_skip <- function(label, reason, unit_counts = NULL) {
    short <- list()
    if (!is.null(unit_counts)) {
      for (key in all_units) {
        n <- if (key %in% names(unit_counts)) as.integer(unit_counts[[key]]) else 0L
        if (n < min_unit_cells) {
          short[[length(short) + 1L]] <- list(unit = unit_label[[key]], condition = unit_condition_of[[key]], cells = n)
        }
      }
    }
    skip_details[[length(skip_details) + 1L]] <<- list(cell_type = label, reason = reason, short_units = head(short, 64L))
  }
  tested_genes <- character()

  for (label in cell_types) {
    cells <- names(assigned_sample)[valid & cell_type == label]
    sample_ids <- assigned_sample[cells]
    unit_keys <- vapply(sample_ids, function(sample_id) {
      sample <- sample_lookup[[sample_id]]
      paste(sample$condition, sample$unit_id, sep = "::")
    }, character(1))
    unit_counts <- table(unit_keys)
    kept_units <- names(unit_counts)[unit_counts >= min_unit_cells]
    keep_cell <- unit_keys %in% kept_units
    cells <- cells[keep_cell]
    unit_keys <- unit_keys[keep_cell]
    unit_condition <- sub("::.*$", "", kept_units)
    # Every condition needs two units with enough cells in this cell type.
    if (any(vapply(design$levels, function(level) sum(unit_condition == level), integer(1)) < 2L)) {
      skipped <- c(skipped, label)
      note_skip(label, "few_cells", unit_counts)
      next
    }
    membership <- Matrix::sparse.model.matrix(~ 0 + factor(unit_keys, levels = kept_units))
    colnames(membership) <- kept_units
    pseudobulk <- counts[, cells, drop = FALSE] %*% membership
    condition <- factor(unit_condition, levels = design$levels)
    # A unit's batch is its samples' batch; a unit (donor) spanning two
    # batches cannot be adjusted for and the cell type is skipped.
    unit_batch <- if (isTRUE(design$by_batch)) {
      vapply(kept_units, function(key) {
        batches <- unique(vapply(sample_ids[keep_cell][unit_keys == key], function(sample_id) {
          sample_lookup[[sample_id]]$batch
        }, character(1)))
        if (length(batches) == 1L) batches else NA_character_
      }, character(1))
    } else NULL
    if (!is.null(unit_batch) && anyNA(unit_batch)) {
      skipped <- c(skipped, label)
      note_skip(label, "unit_spans_batches")
      next
    }
    donor <- factor(sub("^[^:]+::", "", kept_units))
    batch <- if (!is.null(unit_batch)) factor(unit_batch) else NULL
    model <- if (design$paired && !is.null(batch)) {
      stats::model.matrix(~ donor + batch + condition)
    } else if (design$paired) {
      stats::model.matrix(~ donor + condition)
    } else if (!is.null(batch)) {
      stats::model.matrix(~ batch + condition)
    } else {
      stats::model.matrix(~ condition)
    }
    if (qr(model)$rank < ncol(model)) {
      skipped <- c(skipped, label)
      note_skip(label, "confounded")
      next
    }
    y <- edgeR::DGEList(counts = pseudobulk)
    keep_gene <- edgeR::filterByExpr(y, design = model, min.count = 10)
    if (sum(keep_gene) < 2L) {
      skipped <- c(skipped, label)
      note_skip(label, "few_expressed_genes")
      next
    }
    y <- edgeR::calcNormFactors(y[keep_gene, , keep.lib.sizes = FALSE])
    y <- edgeR::estimateDisp(y, model, robust = TRUE)
    fit <- edgeR::glmQLFit(y, model, robust = TRUE)
    condition_columns <- paste0("condition", design$levels[-1])
    coefficient <- match(condition_columns, colnames(model))
    if (anyNA(coefficient)) stop("Condition coefficient is unavailable.")
    # One coefficient: the two-condition test. Several: a joint quasi-likelihood
    # F-test that any condition differs from the reference (ANOVA-like).
    table_out <- edgeR::topTags(edgeR::glmQLFTest(fit, coef = coefficient), n = Inf, sort.by = "PValue")$table
    table_out$gene <- rownames(table_out)
    table_out$cell_type <- label
    log_fc <- if (length(coefficient) == 1L) table_out$logFC else {
      # The largest change from the reference level, with its sign.
      changes <- as.matrix(table_out[, grep("^logFC", colnames(table_out)), drop = FALSE])
      changes[cbind(seq_len(nrow(changes)), max.col(abs(changes), ties.method = "first"))]
    }
    table_out <- data.frame(
      cell_type = table_out$cell_type, gene = table_out$gene,
      log_fc = log_fc, log_cpm = table_out$logCPM,
      f_statistic = table_out$F, p_value = table_out$PValue, fdr = table_out$FDR,
      stringsAsFactors = FALSE
    )
    result_parts[[length(result_parts) + 1L]] <- table_out
    tested_genes <- union(tested_genes, table_out$gene)
  }
  result_table <- if (length(result_parts)) do.call(rbind, result_parts) else data.frame(
    cell_type = character(), gene = character(), log_fc = numeric(), log_cpm = numeric(),
    f_statistic = numeric(), p_value = numeric(), fdr = numeric(), stringsAsFactors = FALSE
  )
  if (nrow(result_table) > 500000L) stop("Pseudobulk result exceeds the supported row limit.")
  significant <- result_table[is.finite(result_table$fdr) & result_table$fdr <= 0.05, , drop = FALSE]
  # The preview lists well-expressed genes first: a gene made at a very low
  # level in one condition and not the other gets a huge fold change and a
  # small p-value, yet says little. The full table keeps every gene.
  low_expression <- !is.finite(result_table$log_cpm) | result_table$log_cpm < TOP_RESULT_MIN_LOG_CPM
  top <- head(result_table[order(low_expression, result_table$fdr, result_table$p_value, na.last = TRUE), , drop = FALSE], 50L)
  top_results <- lapply(seq_len(nrow(top)), function(index) list(
    cell_type = as.character(top$cell_type[[index]]), gene = as.character(top$gene[[index]]),
    log_fc = as.numeric(top$log_fc[[index]]), log_cpm = as.numeric(top$log_cpm[[index]]),
    p_value = as.numeric(top$p_value[[index]]), fdr = as.numeric(top$fdr[[index]])
  ))
  list(
    table = result_table,
    summary = list(
      method = if (design$overall) "edgeR QL pseudobulk, overall test" else "edgeR quasi-likelihood pseudobulk",
      count_assay = assay,
      cell_type_column = design$cell_type_column,
      unit_of_replication = design$unit_of_replication,
      paired = design$paired,
      model_formula = design$model_formula,
      sample_count = as.integer(length(design$samples)),
      tested_cell_type_count = as.integer(length(result_parts)),
      tested_gene_count = as.integer(length(tested_genes)),
      significant_result_count = as.integer(nrow(significant)),
      skipped_cell_types = as.list(head(skipped, 128L)),
      skipped_details = head(skip_details, 128L),
      min_cells_per_unit = min_unit_cells,
      top_results = top_results,
      package_versions = list(
        r = as.character(getRversion()),
        seurat = as.character(utils::packageVersion("Seurat")),
        edger = as.character(utils::packageVersion("edgeR")),
        limma = as.character(utils::packageVersion("limma"))
      ),
      warnings = c(
        list(),
        if (design$overall) list(sprintf("Overall test across %d conditions; log_fc is the largest change from the reference.", length(design$levels))),
        if (length(skipped)) list("Cell types without sufficient per-unit cells or replication were skipped.")
      )
    )
  )
}
