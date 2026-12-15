# limma plotMDS on TMM log CPM of one prespecified population.
analysis <- inputs$analysis
meta <- analysis[[]]
sample_id <- as.character(meta[[params[["sample-column"]]]])
if (!length(sample_id) || anyNA(sample_id) || any(!nzchar(trimws(sample_id)))) stop("Missing sample IDs.")
sizes <- table(sample_id)
if (length(sizes) < 3 || any(sizes < params[["min-cells"]])) stop("Use at least three adequately represented samples.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
indicator <- Matrix::sparseMatrix(i = seq_along(sample_id), j = match(sample_id, names(sizes)), x = 1)
bulk <- as.matrix(counts[, rownames(meta), drop = FALSE] %*% indicator)
colnames(bulk) <- names(sizes)
if (any(colSums(bulk) == 0)) stop("Empty RNA library.")
logcpm <- edgeR::cpm(edgeR::calcNormFactors(edgeR::DGEList(bulk)), log = TRUE, prior.count = 2)
logcpm <- logcpm[apply(logcpm, 1, sd) > 0 & rowSums(bulk) > 0, , drop = FALSE]
if (length(sizes)>500 || nrow(logcpm)<2) stop("Use up to 500 samples with variable genes.")
column <- params[["group-column"]]
groups <- rep("all",length(sizes))
if (nzchar(column)) {
  if (!column %in% names(meta)) stop("Missing sample grouping.")
  label <- as.character(meta[[column]])
  if (anyNA(label) || any(!nzchar(trimws(label))) ||
      anyDuplicated(unique(data.frame(sample_id,label))$sample_id)) stop("Use one label per sample.")
  groups <- label[match(names(sizes),sample_id)]
}
top <- min(params[["top"]],nrow(logcpm))
mds <- limma::plotMDS(logcpm,top=top,gene.selection="pairwise",plot=FALSE)
# Undo double centering to recover the original squared pair distances.
d <- mds$distance.matrix.squared
distance <- sqrt(pmax(d-outer(diag(d),diag(d),"+")/2,0))
if (!all(is.finite(distance)) || max(distance)==0) stop("Insufficient sample variation.")
ij <- which(upper.tri(distance),arr.ind=TRUE)
samples <- data.frame(sample_id=names(sizes),group=groups,n_cells=as.numeric(sizes),
                      library_size=colSums(bulk),axis1=mds$x,axis2=mds$y)
pairs <- data.frame(first=names(sizes)[ij[,1]],second=names(sizes)[ij[,2]],leading_logFC=distance[ij])
plot <- ggplot2::ggplot(samples,ggplot2::aes(x=axis1,y=axis2,colour=group)) +
  ggplot2::geom_point(size=3) +
  ggplot2::geom_text(ggplot2::aes(label=sample_id),vjust=-.8,check_overlap=TRUE) +
  ggplot2::coord_equal() + ggplot2::theme_classic() +
  ggplot2::labs(x="Leading log2 fold change 1",y="Leading log2 fold change 2",colour="Group")
write_output("samples",samples)
write_output("distances",pairs)
write_output("figure",plot)
write_output("summary",list(n_samples=nrow(samples),n_genes=nrow(logcpm),top=top))
