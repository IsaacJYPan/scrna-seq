# Seurat cell hashing tutorial. Process a single multiplexed capture.
analysis <- inputs$analysis
assay <- params[["assay"]]
if (!assay %in% SeuratObject::Assays(analysis)) stop("Missing hashtag assay.")
if (any(c("hash_class","hash_tag","hash_margin") %in% names(analysis[[]]))) stop("Existing hash annotations.")
hto <- analysis[[assay]]
if (inherits(hto,"Assay5") && length(SeuratObject::Layers(hto, search = "^counts")) != 1) {
  stop("Use one capture and raw count layer.")
}
counts <- SeuratObject::LayerData(hto, layer = "counts")
if (!setequal(colnames(counts), colnames(analysis))) stop("Hashtags must cover every cell.")
if (nrow(counts) < 2 || nrow(counts) > 96 || ncol(counts) < 10 * (nrow(counts)+1)) {
  stop("Use 2 to 96 hashtags with enough cells for clustering.")
}
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values)) ||
    any(Matrix::rowSums(counts) == 0)) stop("Use nonempty raw hashtag counts.")
tmp <- SeuratObject::CreateSeuratObject(counts, assay = "HTO")
tmp <- Seurat::NormalizeData(tmp, assay = "HTO", normalization.method = "CLR", verbose = FALSE)
tmp <- Seurat::HTODemux(tmp, assay = "HTO", positive.quantile = params[["quantile"]], seed = seed, verbose = FALSE)
calls <- tmp[[]][colnames(analysis),,drop = FALSE]
status <- as.character(calls$HTO_classification.global)
if (length(status) != ncol(analysis) || !all(status %in% c("Singlet","Doublet","Negative")) ||
    any(!is.finite(calls$HTO_margin))) stop("Invalid hashtag results.")
meta <- data.frame(hash_class = status, hash_margin = calls$HTO_margin,
                   hash_tag = ifelse(status == "Singlet", as.character(calls$HTO_maxID), NA_character_),
                   row.names = colnames(analysis))
analysis <- SeuratObject::AddMetaData(analysis, meta)
tags <- table(factor(meta$hash_tag, levels = rownames(counts)))
write_output("analysis", analysis)
write_output("tags", data.frame(tag = names(tags), singlets = as.integer(tags)))
write_output("summary", list(n_singlets = sum(tags), n_doublets = sum(status == "Doublet"),
                             n_negative = sum(status == "Negative")))
