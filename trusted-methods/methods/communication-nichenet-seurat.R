# Upstream Seurat aggregate method. Cell-level DE is exploratory.
analysis <- inputs$analysis
meta <- analysis[[]]
prior <- analysis@misc$nichenet
if (is.null(prior[["weights"]])) stop("Attach the matching NicheNet weighted networks in addition to the ligand-target and LR inputs.")
cols <- c(params[["cell-type-column"]],params[["condition-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Choose distinct population and condition columns.")
types <- as.character(meta[[cols[1]]])
condition <- as.character(meta[[cols[2]]])
arms <- c(params[["reference"]],params[["test"]])
receiver <- params[["receiver"]]
if (anyNA(types) || any(!nzchar(trimws(types))) || anyDuplicated(arms) || !setequal(condition,arms) ||
    !receiver %in% types || length(unique(types))<2 || length(unique(types))>30 ||
    min(table(types,condition))<params[["min-cells"]])
  stop("Use two conditions, a labeled receiver and 2 to 30 populations with adequate cells in each arm.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth==0)) stop("Remove empty cells.")
obj <- SeuratObject::CreateSeuratObject(counts)
obj <- Seurat::NormalizeData(obj,verbose=FALSE)
codes <- paste0("type",match(types,unique(types)))
SeuratObject::Idents(obj) <- codes
obj$arm <- ifelse(condition==arms[2],"Test","Base")
receiver_id <- unique(codes[types==receiver])
lr <- data.frame(from=prior$network$ligand,to=prior$network$receptor)
if (!all(unique(c(lr$from,lr$to)) %in% rownames(obj))) stop("Use minCells zero to preserve network genes.")
set.seed(seed)
result <- nichenetr::nichenet_seuratobj_aggregate(
  receiver=receiver_id,sender=setdiff(unique(codes),receiver_id),seurat_obj=obj,
  condition_colname="arm",condition_oi="Test",condition_reference="Base",
  ligand_target_matrix=prior$scores,lr_network=lr,
  weighted_networks=list(lr_sig=transform(lr,weight=prior[["weights"]])),
  assay_oi="RNA",expression_pct=params[["min-fraction"]],lfc_cutoff=params[["logfc"]],
  geneset=params[["direction"]],top_n_ligands=params[["top"]],verbose=FALSE)
activities <- as.data.frame(result$ligand_activities)
links <- as.data.frame(result$ligand_target_df)
links <- links[!is.na(links$target),,drop=FALSE]
if (!nrow(links) || !any(is.finite(activities$aupr_corrected))) stop("No informative ligand-target links.")
write_output("activities",activities)
write_output("targets",links)
write_output("receptors",as.data.frame(result$ligand_receptor_df))
write_output("response",data.frame(gene=result$background_expressed_genes,
                                     response=result$background_expressed_genes %in% result$geneset_oi))
write_output("resources",data.frame(resource=c("target_matrix","lr_network","weighted_networks"),
                                    sha256=c(prior$sha256,prior$weights_sha256)))
write_output("summary",list(n_ligands=nrow(activities),n_response=length(result$geneset_oi),
                            n_links=nrow(links)))
