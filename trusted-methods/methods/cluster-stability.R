# bluster diagnostics vignette: k-means sweep and bootstrap stability.
analysis <- inputs$analysis
reduction <- params[["reduction"]]
if (!reduction %in% SeuratObject::Reductions(analysis)) stop("Missing input reduction.")
embedding <- SeuratObject::Embeddings(analysis[[reduction]])
dims <- params[["dims"]]
k <- params[["neighbors"]]
if (!setequal(rownames(embedding), colnames(analysis)) || dims > ncol(embedding)) {
  stop("Check embedding dimensions and cell coverage.")
}
embedding <- embedding[colnames(analysis), seq_len(dims), drop = FALSE]
if (any(!is.finite(embedding)) || k >= nrow(embedding)) stop("Invalid embedding or neighbor count.")
set.seed(seed)
if (!requireNamespace("bluster", quietly = TRUE)) stop("bluster is required.")
lo <- params[["min-clusters"]]
hi <- params[["max-clusters"]]
if (lo > hi || hi * 5 > nrow(embedding) || nrow(unique(embedding)) < hi) {
  stop("Choose an ordered range with at least five cells per requested center on average.")
}
evaluate <- function(centers) {
  config <- bluster::KmeansParam(centers = centers, nstart = 5, iter.max = 100)
  labels <- bluster::clusterRows(embedding, BLUSPARAM = config)
  sil <- bluster::approxSilhouette(embedding, labels)$width
  purity <- bluster::neighborPurity(embedding, labels, k = k, weighted = FALSE)$purity
  ari <- bluster::bootstrapStability(embedding, clusters = labels, mode = "index",
    BLUSPARAM = config, iterations = params[["iterations"]], average = "median")
  if (!is.finite(ari) || any(!is.finite(sil)) || any(!is.finite(purity))) stop("Degenerate clustering.")
  data.frame(centers, median_ari = as.numeric(ari), mean_silhouette = mean(sil),
    negative_fraction = mean(sil < 0), mean_purity = mean(purity), smallest_cluster = min(table(labels)))
}
results <- do.call(rbind, lapply(seq.int(lo, hi), evaluate))
write_output("results", results)
write_output("summary", list(n_cells = nrow(embedding), n_partitions = nrow(results),
  median_ari = median(results$median_ari)))
