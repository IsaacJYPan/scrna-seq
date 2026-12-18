# Bin2cell bin_to_cell and conservative fixed-radius expansion of supplied labels.
analysis <- inputs$analysis
assay <- params[["assay"]]
if (!assay %in% SeuratObject::Assays(analysis)) stop("Select the 2 micrometer bin assay.")
a <- analysis[[assay]]
if (inherits(a,"Assay5") && length(SeuratObject::Layers(a,search="^counts"))!=1) stop("Use one count layer.")
counts <- SeuratObject::LayerData(a,layer="counts")
if (assay=="RNA" && !all(grepl("^s_002um_[0-9]{5}_[0-9]{5}-[0-9]+$",colnames(counts)))) stop("Use the prepared HD region for RNA.")
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values<0) || any(values!=floor(values))) stop("Use raw UMI counts.")
cols <- c(params[["column"]],params[["row"]],params[["segment"]],params[["section"]])
meta <- analysis[[]]
if (!all(cols %in% names(meta)) || anyDuplicated(cols)) stop("Check array, segment and section columns.")
m <- meta[colnames(counts),cols,drop=FALSE]
if (anyNA(m) || length(unique(m[[4]]))!=1 || !nzchar(trimws(as.character(m[[4]][1])))) stop("One section with complete metadata required.")
xy <- as.matrix(m[1:2])
if (!is.numeric(xy) || any(!is.finite(xy)) || any(xy!=floor(xy)) || anyDuplicated(xy)) {
  stop("Use unique integer array coordinates in bin units.")
}
labels <- as.character(m[[3]])
if (any(!grepl("^(0|[1-9][0-9]*)$",labels))) stop("Use nonnegative integer segment IDs with 0 for background.")
seeds <- which(labels!="0")
ids <- sort(unique(labels[seeds]))
if (length(ids)<2) stop("Need at least two supplied segments.")
radius <- params[["radius"]]
ambiguous <- 0L
other <- which(labels=="0")
if (radius>0 && length(other)) {
  index <- BiocNeighbors::buildIndex(xy[seeds,,drop=FALSE],BNPARAM=BiocNeighbors::VptreeParam())
  for (start in seq(1,length(other),by=4096)) {
    idx <- other[start:min(start+4095,length(other))]
    hits <- BiocNeighbors::queryNeighbors(index,xy[idx,,drop=FALSE],threshold=radius+1e-8)
    calls <- vapply(seq_along(idx),function(i) {
      d <- hits$distance[[i]]
      if (!length(d)) return("0")
      tied <- unique(labels[seeds[hits$index[[i]][d==min(d)]]])
      if (length(tied)==1) tied else NA_character_
    },character(1))
    ambiguous <- ambiguous + sum(is.na(calls))
    labels[idx] <- ifelse(is.na(calls),"0",calls)
  }
}
keep <- which(labels!="0")
map <- Matrix::sparseMatrix(i=keep,j=match(labels[keep],ids),x=1,dims=c(ncol(counts),length(ids)))
sums <- counts %*% map
colnames(sums) <- paste0("segment",ids)
sizes <- Matrix::colSums(map)
centroids <- as.matrix(Matrix::crossprod(map,xy))/sizes
if (sum(sums)!=sum(counts[,keep,drop=FALSE]) || !sum(sums)) stop("Check assigned UMI totals.")
info <- data.frame(segment_id=ids,field=as.character(m[[4]][1]),bins=sizes,
                   x=2*centroids[,1],y=2*centroids[,2],row.names=colnames(sums))
result <- SeuratObject::CreateSeuratObject(counts=sums,assay="Spatial",meta.data=info)
write_output("analysis",result)
write_output("segments",info)
write_output("summary",list(n_segments=length(ids),n_bins=length(keep),n_unassigned=ncol(counts)-length(keep),
                            n_ambiguous=ambiguous,assigned_umi=sum(sums),unassigned_umi=sum(counts)-sum(sums)))
