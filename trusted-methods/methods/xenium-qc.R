# Seurat spatial_vignette_2.Rmd, Mouse Brain: 10x Xenium. Recompute raw
# transcript and feature totals. Flag questionable segments without removal.
analysis <- inputs$analysis
meta <- analysis[[]]
assays <- SeuratObject::Assays(analysis)
if ("Xenium" %in% assays) {
  assay <- analysis[["Xenium"]]
} else if (all(c("RNA","ControlProbe","ControlCodeword") %in% assays)) {
  assay <- analysis[["RNA"]]
} else stop("Use a Xenium assay or a Xenium feature matrix with both control assays.")
if (inherits(assay, "Assay5")) assay <- SeuratObject::JoinLayers(assay, layers = "counts")
counts <- SeuratObject::LayerData(assay, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Xenium counts must cover every cell.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use integer transcript counts.")
counts <- counts[, rownames(meta), drop = FALSE]
field_col <- params[["field-column"]]
if (nzchar(field_col) && !field_col %in% names(meta)) stop("Missing field column.")
field <- if (nzchar(field_col)) as.character(meta[[field_col]]) else rep("all", nrow(meta))
if (anyNA(field) || any(!nzchar(trimws(field)))) stop("Incomplete field labels.")
qc <- data.frame(transcripts = Matrix::colSums(counts), detected = Matrix::colSums(counts > 0),
                 row.names = rownames(meta))
qc$low_signal <- qc$transcripts < params[["min-counts"]] | qc$detected < params[["min-genes"]]
area_cols <- c(params[["area-column"]], params[["nucleus-column"]])
if (any(nzchar(area_cols))) {
  if (!all(nzchar(area_cols)) || anyDuplicated(area_cols) || !all(area_cols %in% names(meta))) {
    stop("Choose both cell and nuclear area columns or leave both blank.")
  }
  area <- meta[[area_cols[1]]]
  nucleus <- meta[[area_cols[2]]]
  if (!is.numeric(area) || !is.numeric(nucleus)) stop("Areas must be numeric in the same units.")
  qc$invalid_area <- !is.finite(area) | !is.finite(nucleus) | area <= 0 | nucleus < 0 | nucleus > area
  qc$nuclear_fraction <- ifelse(qc$invalid_area, NA_real_, nucleus / area)
  qc$transcript_density <- ifelse(qc$invalid_area, NA_real_, qc$transcripts / area)
  qc$review <- qc$low_signal | qc$invalid_area
} else {
  qc$review <- qc$low_signal
}
fields <- do.call(rbind, lapply(split(seq_len(nrow(meta)), field), function(i) {
  data.frame(field = field[i[1]], cells = length(i), median_transcripts = median(qc$transcripts[i]),
             median_genes = median(qc$detected[i]), empty = sum(qc$transcripts[i] == 0),
             low_signal = sum(qc$low_signal[i]), review = sum(qc$review[i]))
}))
names(qc) <- paste0("xqc_", names(qc))
if (any(names(qc) %in% names(meta))) stop("Existing Xenium QC columns would be overwritten.")
analysis <- SeuratObject::AddMetaData(analysis, qc)
write_output("analysis", analysis)
write_output("fields", fields)
write_output("summary", list(n_cells = nrow(meta), n_review = sum(qc$xqc_review),
  n_empty = sum(qc$xqc_transcripts == 0), areas_checked = all(nzchar(area_cols))))
