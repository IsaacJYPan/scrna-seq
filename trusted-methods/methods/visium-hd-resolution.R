# Seurat Visium HD vignette: bin.size = c(8, 16) and per-assay count QC.
# Compare the same section at two resolutions without matching barcodes.
analysis <- inputs$analysis
assays <- c(params[["fine-assay"]], params[["coarse-assay"]])
pool <- identical(params[["source"]],"pool")
if (pool) assays[2] <- "pooled.016um"
if (!pool && (anyDuplicated(assays) || !all(assays %in% SeuratObject::Assays(analysis)))) {
  stop("Select distinct 8 and 16 micrometer assays for the same section.")
}
read_bins <- function(i) {
  if (!assays[i] %in% SeuratObject::Assays(analysis)) stop("Select the 8 micrometer assay.")
  assay <- analysis[[assays[i]]]
  if (inherits(assay, "Assay5")) {
    if (length(SeuratObject::Layers(assay, search = "^counts")) != 1) stop("Use one count layer per resolution.")
  }
  counts <- SeuratObject::LayerData(assay, layer = "counts")
  values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
  if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Expected raw counts.")
  counts
}
fine_counts <- read_bins(1)
excluded <- 0L
if (pool) {
  ids <- colnames(fine_counts)
  if (!length(ids) || anyDuplicated(ids) || !all(grepl("^s_008um_[0-9]{5}_[0-9]{5}-[0-9]+$",ids)) ||
      length(unique(sub("^.*-","",ids)))!=1) stop("Use one section of unique Space Ranger 8 um barcodes.")
  row <- as.integer(substr(ids,9,13))
  col <- as.integer(substr(ids,15,19))
  block <- paste(row %/% 2,col %/% 2,sep="_")
  sizes <- table(block)
  keep <- block %in% names(sizes)[sizes==4]
  if (!any(keep)) stop("No complete 2 by 2 blocks of fine bins.")
  excluded <- sum(!keep)
  fine_counts <- fine_counts[,keep,drop=FALSE]
  block <- block[keep]
  groups <- unique(block)
  map <- Matrix::sparseMatrix(i=seq_along(block),j=match(block,groups),x=1,
                              dimnames=list(colnames(fine_counts),groups))
  coarse_counts <- fine_counts %*% map
} else {
  coarse_counts <- read_bins(2)
}
summarize_bins <- function(i) {
  counts <- if (i==1) fine_counts else coarse_counts
  totals <- Matrix::colSums(counts)
  if (!sum(totals)) stop("Empty resolution.")
  size <- c(8, 16)[i]
  qc <- data.frame(assay = assays[i], bin_um = size, bins = ncol(counts),
    nominal_area_um2 = ncol(counts)*size^2, total_umi = sum(totals),
    umi_per_um2 = mean(totals)/size^2, empty_fraction = mean(totals == 0),
    median_umi = median(totals), median_features = median(Matrix::colSums(counts > 0)))
  list(qc = qc, total = Matrix::rowSums(counts), detected = Matrix::rowMeans(counts > 0))
}
fine <- summarize_bins(1)
coarse <- summarize_bins(2)
if (!setequal(names(fine$total), names(coarse$total))) stop("Use matching feature universes.")
genes <- names(fine$total)
profiles <- data.frame(gene = genes, fine_umi = fine$total, coarse_umi = coarse$total[genes],
  fine_detection = fine$detected, coarse_detection = coarse$detected[genes], row.names = NULL)
profiles$detection_change_pp <- 100 * (profiles$coarse_detection - profiles$fine_detection)
profiles$share_change_pp <- 100 * (profiles$coarse_umi / sum(coarse$total) - profiles$fine_umi / sum(fine$total))
profiles <- profiles[order(-abs(profiles$detection_change_pp), profiles$gene), ]
write_output("profiles", head(profiles, params[["top"]]))
write_output("bins", rbind(fine$qc, coarse$qc))
write_output("summary", list(excluded_bins = excluded, n_features = length(genes), fine_bins = fine$qc$bins, coarse_bins = coarse$qc$bins,
  area_ratio = coarse$qc$nominal_area_um2 / fine$qc$nominal_area_um2,
  umi_ratio = coarse$qc$total_umi / fine$qc$total_umi))
