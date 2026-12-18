# SoupX PBMC vignette using the retained EmptyDrops barcodes.
analysis <- inputs$analysis
meta <- analysis[[]]
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Missing RNA assay.")
if ("orig.ident" %in% names(meta) && length(unique(meta$orig.ident)) != 1) stop("Use one capture.")
rna <- analysis[["RNA"]]
if (inherits(rna,"Assay5") && length(SeuratObject::Layers(rna,search="^counts")) != 1) {
  stop("One unfiltered counts layer required.")
}
counts <- SeuratObject::LayerData(rna,layer="counts")
if (!setequal(colnames(counts),rownames(meta))) stop("Need counts for every barcode.")
counts <- counts[,rownames(meta),drop=FALSE]
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
totals <- Matrix::colSums(counts)
if (!"emptydrops_call" %in% names(meta) ||
    !all(meta$emptydrops_call %in% c("nonempty","unresolved","untested"))) stop("Use a complete EmptyDrops result.")
cells <- meta$emptydrops_call == "nonempty"
ambient <- meta$emptydrops_call == "untested" & totals > 0 & totals <= params[["ceiling"]]
if (sum(ambient) < 100 || sum(totals[ambient]) < 1000) stop("Need raw ambient droplets before subsetting.")
if (sum(cells) < 100 || nrow(counts) < 100 || any(totals[cells] <= 0)) stop("Use 100 or more called cells and genes.")
set.seed(seed)
toc <- counts[,cells,drop=FALSE]
sc <- SoupX::SoupChannel(counts[,ambient,drop=FALSE], toc, calcSoupProfile=FALSE)
sc <- SoupX::estimateSoup(sc, soupRange=c(0,params[["ceiling"]]+1))
tmp <- SeuratObject::CreateSeuratObject(toc)
tmp <- Seurat::NormalizeData(tmp,verbose=FALSE)
tmp <- Seurat::FindVariableFeatures(tmp,nfeatures=min(2000,nrow(tmp)),verbose=FALSE)
tmp <- Seurat::ScaleData(tmp,verbose=FALSE)
tmp <- Seurat::RunPCA(tmp,npcs=15,seed.use=seed,verbose=FALSE)
tmp <- Seurat::FindNeighbors(tmp,dims=1:15,verbose=FALSE)
tmp <- Seurat::FindClusters(tmp,resolution=params[["resolution"]],random.seed=seed,verbose=FALSE)
groups <- as.character(SeuratObject::Idents(tmp))
if (length(unique(groups)) < 2) stop("Need distinct preliminary clusters for SoupX.")
sc <- SoupX::setClusters(sc,setNames(groups,colnames(tmp)))
if (params[["mode"]] == "automatic") {
  sc <- SoupX::autoEstCont(sc, doPlot=FALSE, verbose=FALSE)
} else {
  sc <- SoupX::setContaminationFraction(sc,params[["fraction"]])
}
corrected <- SoupX::adjustCounts(sc,roundToInt=TRUE,verbose=0)
if (!identical(dimnames(corrected),dimnames(toc)) || any(!is.finite(corrected@x)) ||
    any(corrected@x < 0) || any(Matrix::colSums(corrected) == 0)) stop("Invalid corrected counts.")
# Rebuild from corrected counts to avoid stale reductions and QC summaries.
info <- meta[cells, setdiff(names(meta),c("nCount_RNA","nFeature_RNA","percent.mt","seurat_clusters")),drop=FALSE]
result <- SeuratObject::CreateSeuratObject(corrected,meta.data=info)
result[["RawRNA"]] <- SeuratObject::CreateAssay5Object(counts=toc)
result$soupx_cluster <- groups
result$soupx_fraction <- sc$metaData$rho
write_output("analysis",result)
write_output("profile",data.frame(gene=rownames(sc$soupProfile),proportion=sc$soupProfile$est))
write_output("summary",list(n_cells=ncol(result),n_ambient=sum(ambient),fraction=mean(sc$metaData$rho),
                            removed=1-sum(corrected)/sum(toc)))
