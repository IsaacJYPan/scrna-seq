# ENACT area weights on externally segmented 2 micrometer bins.
analysis <- inputs$analysis
assay <- "RNA"
if (!assay %in% SeuratObject::Assays(analysis)) stop("Select the 2 micrometer bin assay.")
a <- analysis[[assay]]
if (inherits(a,"Assay5") && length(SeuratObject::Layers(a,search="^counts"))!=1) stop("Use one count layer.")
counts <- SeuratObject::LayerData(a,layer="counts")
if (assay=="RNA" && !all(grepl("^s_002um_[0-9]{5}_[0-9]{5}-[0-9]+$",colnames(counts)))) stop("Use the prepared HD region for RNA.")
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values<0) || any(values!=floor(values))) stop("Use raw UMI counts.")
parts <- analysis@misc$hd_shared
ids <- colnames(counts)
labels <- analysis[[]][ids,"segment_id"]
if (is.null(parts) || is.null(labels) || anyNA(labels) || !is.numeric(labels) ||
    !all(parts$barcode %in% ids)) stop("Use the prepared HD region with all shared bins.")
segments <- sort(unique(labels[labels>0]))
single <- which(labels>0)
bins <- match(parts$barcode,ids)
if (any(labels[bins]!=0) || any(!parts$segment %in% segments) || min(table(bins))<2 ||
    anyDuplicated(parts[1:2]) || any(!is.finite(parts$fraction)) || any(parts$fraction<=0) ||
    any(rowsum(parts$fraction,bins)>1+1e-10)) stop("Check shared area fractions and unique segment assignments.")
genes <- trimws(strsplit(params[["genes"]],",",fixed=TRUE)[[1]])
if (!length(genes) || length(genes)>100 || anyDuplicated(genes) || !all(genes %in% rownames(counts)) ||
    length(genes)*length(segments)>500000) stop("Select measured genes for up to 500000 segment and gene combinations.")
map <- Matrix::sparseMatrix(i=c(single,bins),j=match(c(labels[single],parts$segment),segments),
                            x=c(rep(1,length(single)),parts$fraction),dims=c(length(ids),length(segments)))
estimates <- counts[genes,,drop=FALSE] %*% map
depth <- Matrix::colSums(counts)
assigned <- as.numeric(Matrix::crossprod(map,depth))
lost <- sum(depth*(1-Matrix::rowSums(map)))
if (abs(sum(assigned)+lost-sum(depth))>1e-6 || sum(assigned)<=0) stop("Check assigned mass.")
write_output("estimates",data.frame(segment=rep(segments,each=length(genes)),gene=rep(genes,length(segments)),
                                    estimated_umi=as.numeric(estimates)))
write_output("segments",data.frame(segment=segments,effective_bins=Matrix::colSums(map),estimated_total=assigned))
write_output("summary",list(n_segments=length(segments),n_shared=length(unique(bins)),
                            assigned_umi=sum(assigned),unassigned_umi=lost))
