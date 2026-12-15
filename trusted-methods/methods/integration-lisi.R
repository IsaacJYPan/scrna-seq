# Korsunsky et al. LISI for technical mixing and biological separation.
analysis <- inputs$analysis
reduction <- params[["reduction"]]
if (!reduction %in% SeuratObject::Reductions(analysis)) stop("Missing input reduction.")
embedding <- SeuratObject::Embeddings(analysis[[reduction]])
dims <- params[["dims"]]
if (!setequal(rownames(embedding), colnames(analysis)) || dims > ncol(embedding)) {
  stop("Check embedding dimensions and cell coverage.")
}
embedding <- embedding[colnames(analysis), seq_len(dims), drop = FALSE]
perplexity <- params[["perplexity"]]
if (3*perplexity > nrow(embedding) || any(!is.finite(embedding)) || anyDuplicated(embedding)) {
  stop("Use finite distinct embeddings with at least three times the perplexity in cells.")
}
columns <- c(params[["batch-column"]],params[["label-column"]])
meta <- analysis[[]]
if (!all(columns %in% names(meta)) || anyDuplicated(columns)) stop("Specify distinct batch and biological labels.")
info <- data.frame(batch=as.character(meta[[columns[1]]]),type=as.character(meta[[columns[2]]]),row.names=rownames(meta))
if (anyNA(info) || any(!nzchar(trimws(c(info$batch,info$type)))) ||
    length(unique(info$batch)) < 2 || length(unique(info$type)) < 2) stop("Use complete, varying labels.")
if (!any(vapply(split(info$batch,info$type),function(b) length(unique(b))>1,logical(1)))) {
  stop("No biological type spans batches.")
}
scores <- lisi::compute_lisi(embedding,info,c("batch","type"),perplexity=perplexity)
if (!identical(rownames(scores),rownames(info)) || any(!is.finite(as.matrix(scores))) ||
    any(as.matrix(scores)<1-1e-5)) stop("Invalid neighborhood weights. Check embedding scale.")
groups <- split(seq_len(nrow(info)),info$type)
by_type <- do.call(rbind,lapply(groups,function(i) {
  data.frame(cell_type=info$type[i[1]],cells=length(i),batches=length(unique(info$batch[i])),
             median_ilisi=median(scores$batch[i]),median_clisi=median(scores$type[i]))
}))
write_output("types",by_type)
write_output("scores",data.frame(cell=rownames(info),ilisi=scores$batch,clisi=scores$type))
write_output("summary",list(n_cells=nrow(info),median_ilisi=median(scores$batch),median_clisi=median(scores$type)))
