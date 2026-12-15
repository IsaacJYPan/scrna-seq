# Hao et al., Seurat weighted nearest neighbor CITE-seq tutorial.
analysis <- inputs$analysis
if (any(c("wnn_cluster","wnn_rna_weight","wnn_adt_weight") %in% names(analysis[[]]))) {
  stop("Existing WNN annotations.")
}
read_counts <- function(name) {
  if (!name %in% SeuratObject::Assays(analysis)) stop("Need RNA and ADT assays.")
  assay <- analysis[[name]]
  if (inherits(assay,"Assay5") && length(SeuratObject::Layers(assay,search="^counts")) != 1) {
    stop("Use one raw counts layer per assay.")
  }
  x <- SeuratObject::LayerData(assay,layer="counts")
  if (!setequal(colnames(x),colnames(analysis))) stop("Both assays must cover every cell.")
  values <- if (inherits(x,"sparseMatrix")) x@x else x
  if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values)) ||
      any(Matrix::colSums(x) == 0)) stop("Use nonempty raw integer libraries.")
  x[,colnames(analysis),drop=FALSE]
}
rna <- read_counts("RNA")
adt <- read_counts("ADT")
d1 <- params[["rna-dims"]]
d2 <- params[["adt-dims"]]
if (ncol(rna) < 100 || nrow(rna) < 100 || nrow(adt) <= d2) stop("Need 100 cells, 100 genes and more proteins than requested PCs.")
set.seed(seed)
tmp <- SeuratObject::CreateSeuratObject(rna)
tmp <- Seurat::NormalizeData(tmp,verbose=FALSE)
tmp <- Seurat::FindVariableFeatures(tmp,nfeatures=min(2000,nrow(rna)),verbose=FALSE)
tmp <- Seurat::ScaleData(tmp,verbose=FALSE)
tmp <- Seurat::RunPCA(tmp,npcs=d1,seed.use=seed,verbose=FALSE)
tmp[["ADT"]] <- SeuratObject::CreateAssay5Object(counts=adt)
SeuratObject::DefaultAssay(tmp) <- "ADT"
SeuratObject::VariableFeatures(tmp) <- rownames(adt)
tmp <- Seurat::NormalizeData(tmp,normalization.method="CLR",margin=2,verbose=FALSE)
tmp <- Seurat::ScaleData(tmp,verbose=FALSE)
tmp <- Seurat::RunPCA(tmp,reduction.name="apca",reduction.key="APC_",npcs=d2,seed.use=seed,verbose=FALSE)
tmp <- Seurat::FindMultiModalNeighbors(tmp, reduction.list=list("pca","apca"),
  dims.list=list(seq_len(d1),seq_len(d2)),knn.range=min(200,floor(ncol(tmp)/3)),
  modality.weight.name=c("rna_weight","adt_weight"),verbose=FALSE)
tmp <- Seurat::FindClusters(tmp,graph.name="wsnn",algorithm=3,resolution=params[["resolution"]],
                           random.seed=seed,cluster.name="wnn_label",verbose=FALSE)
m <- tmp[[]][colnames(analysis),,drop=FALSE]
if (length(m$rna_weight)!=ncol(analysis) || length(m$adt_weight)!=ncol(analysis) ||
    any(!is.finite(m$rna_weight + m$adt_weight)) || any(abs(m$rna_weight + m$adt_weight - 1)>1e-6) ||
    anyNA(m$wnn_label)) stop("Incomplete weighted neighbors.")
meta <- data.frame(wnn_cluster=as.character(m$wnn_label),wnn_rna_weight=m$rna_weight,
                   wnn_adt_weight=m$adt_weight,row.names=rownames(m))
analysis <- SeuratObject::AddMetaData(analysis,meta)
clusters <- table(meta$wnn_cluster)
write_output("analysis",analysis)
write_output("clusters",data.frame(cluster=names(clusters),cells=as.integer(clusters)))
write_output("summary",list(n_cells=nrow(meta),n_clusters=length(clusters),mean_rna_weight=mean(m$rna_weight)))
