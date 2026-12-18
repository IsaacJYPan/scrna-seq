analysis <- inputs$analysis
meta <- analysis[[]]
cols <- c(params[["sample-column"]],params[["donor-column"]],params[["condition-column"]],params[["cell-type-column"]])
if (!all(cols %in% names(meta)) || anyDuplicated(cols)) stop("Supply distinct sample, donor, condition and type columns.")
m <- meta[cols]
names(m) <- c("sample_id","donor","condition","population")
m[] <- lapply(m,as.character)
if (anyNA(m) || any(!nzchar(trimws(unlist(m))))) stop("Incomplete design labels.")
info <- unique(m[1:3])
if (anyDuplicated(info$sample_id)) stop("Conflicting sample metadata.")
arms <- c(params[["reference"]],params[["test"]])
if (anyDuplicated(arms) || !setequal(info$condition,arms) || min(table(info$condition))<3) stop("Need two groups of three or more samples.")
info$treated <- as.integer(info$condition==arms[2])
if (params[["design"]]=="paired") {
  if (any(table(info$donor,info$condition)!=1)) stop("Use complete donor pairs.")
} else {
  if (anyDuplicated(info$donor)) stop("Independent samples require unique donors.")
}
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
prior <- analysis@misc$nichenet
if (!isTRUE(prior$multi_sample)) stop("Prepare one multi-sample capture with matched NicheNet resources.")
pop <- sort(unique(m$population))
if (length(pop)<2 || length(pop)>15 || any(table(m$population,m$sample_id)<params[["min-cells"]]))
  stop("Select 2 to 15 populations with sufficient cells per sample.")
if (any(depth==0) || ncol(counts)>100000) stop("Use up to 100000 nonempty libraries.")
codes <- paste0("P",seq_along(pop))
md <- data.frame(population=factor(codes[match(m$population,pop)]),
                 specimen=factor(paste0("S",match(m$sample_id,info$sample_id))),
                 arm=factor(ifelse(m$condition==arms[2],"Test","Base")),
                 donor=factor(paste0("D",match(m$donor,unique(m$donor)))),row.names=rownames(m))
sce <- SingleCellExperiment::SingleCellExperiment(assays=list(counts=counts),colData=md)
set.seed(seed)
fit <- multinichenetr::multi_nichenet_analysis(sce=sce,celltype_id="population",sample_id="specimen",
  group_id="arm",batches=NA,covariates=if (params[["design"]]=="paired") "donor" else NA,
  lr_network=prior$network,ligand_target_matrix=prior$scores,
  contrasts_oi="'Test-Base','Base-Test'",
  contrast_tbl=tibble::tibble(contrast=c("Test-Base","Base-Test"),group=c("Test","Base")),
  senders_oi=codes,receivers_oi=codes,min_cells=as.numeric(params[["min-cells"]]),
  fraction_cutoff=params[["min-fraction"]],logFC_threshold=params[["logfc"]],
  p_val_threshold=params[["fdr"]],p_val_adj=TRUE,empirical_pval=FALSE,
  top_n_target=min(250,nrow(prior$scores)),n.cores=1)
tables <- fit$prioritization_tables
restore <- function(tab) {
  tab <- as.data.frame(tab)
  for (key in intersect(c("sender","receiver","cluster_id"),names(tab)))
    tab[[key]] <- pop[match(as.character(tab[[key]]),codes)]
  for (key in intersect(c("group","top_group"),names(tab)))
    tab[[key]] <- arms[match(as.character(tab[[key]]),c("Base","Test"))]
  if ("sample" %in% names(tab))
    tab$sample <- info$sample_id[match(as.character(tab$sample),paste0("S",seq_len(nrow(info))))]
  tab$id <- NULL
  tab
}
results <- restore(tables$group_prioritization_tbl)
details <- restore(tables$sample_prioritization_tbl)
ranked <- is.finite(results$prioritization_score)
if (!any(ranked)) stop("No finite MultiNicheNet priorities. Review expression and DE thresholds.")
write_output("results",results[order(-results$prioritization_score,na.last=TRUE),])
write_output("specimens",details)
write_output("targets",restore(tables$ligand_activities_target_de_tbl))
write_output("de",restore(fit$celltype_de))
write_output("samples",info)
write_output("resources",data.frame(resource=c("target_matrix","lr_network"),sha256=prior$sha256))
write_output("summary",list(n_samples=nrow(info),n_populations=length(pop),n_ranked=sum(ranked),
                            n_unranked=sum(!ranked)))
