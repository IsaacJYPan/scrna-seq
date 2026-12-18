# Exact scIB silhouette scores on a saved embedding.
analysis <- inputs$analysis
reduction <- params[["reduction"]]
if (!reduction %in% SeuratObject::Reductions(analysis)) stop("Select an existing reduction.")
m <- analysis[[]]
columns <- c(params[["batch-column"]],params[["label-column"]])
if (anyDuplicated(columns) || !all(columns %in% names(m))) stop("Choose distinct batch and cell type columns.")
batch <- as.character(m[[columns[1]]])
types <- as.character(m[[columns[2]]])
if (anyNA(c(batch,types)) || any(!nzchar(trimws(c(batch,types)))) || length(unique(batch))<2)
  stop("Use complete labels and at least two batches.")
z <- SeuratObject::Embeddings(analysis[[reduction]])
dims <- params[["dims"]]
if (nrow(z)>5000 || ncol(z)<dims || !setequal(rownames(z),rownames(m)))
  stop("Check dimensions and use at most 5000 cells for exact distances.")
z <- z[rownames(m),seq_len(dims),drop=FALSE]
if (any(!is.finite(z)) || length(unique(types))<2 || !anyDuplicated(types))
  stop("Use finite coordinates and at least two replicated labels.")
if (length(unique(types))*length(unique(batch))>nrow(m)/2 || min(table(types,batch))<2)
  stop("Every label needs at least two cells in every batch.")
widths <- function(x,groups) {
  distances <- stats::dist(x)
  if (any(!is.finite(distances)) || max(distances)==0) stop("Degenerate embedding distances.")
  cluster::silhouette(as.integer(factor(groups)),distances)[,"sil_width"]
}
bio <- (widths(z,types)+1)/2
reports <- lapply(split(seq_len(nrow(m)),types),function(i) {
  mixing <- 1-abs(widths(z[i,,drop=FALSE],batch[i]))
  data.frame(population=types[i[1]],cells=length(i),label_asw=mean(bio[i]),batch_asw=mean(mixing))
})
scores <- do.call(rbind,reports)
write_output("groups",scores)
write_output("summary",list(n_groups=nrow(scores),label_asw=mean(bio),batch_asw=mean(scores$batch_asw)))
