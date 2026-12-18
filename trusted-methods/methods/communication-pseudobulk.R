# LIANA+ df_to_lr approach. Separate marginal DE tests for both partners.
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
  design <- model.matrix(~factor(donor)+treated,info)
} else {
  if (anyDuplicated(info$donor)) stop("Independent samples require unique donors.")
  design <- model.matrix(~treated,info)
}
colnames(design) <- paste0("term",seq_len(ncol(design)))
sender <- params[["sender"]]
receiver <- params[["receiver"]]
if (sender==receiver) stop("Use distinct sender and receiver populations.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth == 0)) stop("Empty RNA library.")
db <- if (params[["species"]] == "human") CellChat::CellChatDB.human else CellChat::CellChatDB.mouse
pairs <- unique(db$interaction[db$interaction$annotation == "Secreted Signaling", c("ligand","receptor")])
genes <- setdiff(intersect(rownames(counts), db$geneInfo$Symbol), rownames(db$complex))
pairs <- pairs[pairs$ligand %in% genes & pairs$receptor %in% genes, , drop = FALSE]
if (!nrow(pairs)) stop("No measured single-gene secreted interactions. Check species and gene symbols.")
estimate <- function(pop) {
  selected <- which(m$population==pop)
  index <- match(m$sample_id[selected],info$sample_id)
  n <- tabulate(index,nrow(info))
  if (any(n<params[["min-cells"]])) stop("Insufficient cells of each partner per sample.")
  map <- Matrix::sparseMatrix(i=selected,j=index,x=1,dims=c(ncol(counts),nrow(info)))
  bulk <- as.matrix(counts %*% map)
  colnames(bulk) <- info$sample_id
  y <- edgeR::DGEList(bulk)
  keep <- edgeR::filterByExpr(y,design=design)
  if (sum(keep)<20) stop("Insufficient expressed genes for normalization.")
  y <- edgeR::calcNormFactors(y[keep,,keep.lib.sizes=FALSE])
  y <- edgeR::estimateDisp(y,design,robust=TRUE)
  model <- edgeR::glmQLFit(y,design,robust=TRUE)
  test <- edgeR::glmQLFTest(model,coef=ncol(design))$table
  test$fdr <- p.adjust(test$PValue,"BH")
  list(test=test,n=n)
}
s <- estimate(sender)
r <- estimate(receiver)
pairs <- pairs[pairs$ligand %in% rownames(s$test) & pairs$receptor %in% rownames(r$test),,drop=FALSE]
if (!nrow(pairs)) stop("No detectable ligand and receptor pairs.")
l <- s$test[pairs$ligand,]
v <- r$test[pairs$receptor,]
results <- data.frame(ligand=pairs$ligand,receptor=pairs$receptor,ligand_logFC=l$logFC,ligand_fdr=l$fdr,
                      receptor_logFC=v$logFC,receptor_fdr=v$fdr)
info$sender_cells <- s$n
info$receiver_cells <- r$n
write_output("samples",info)
write_output("results",results)
write_output("summary",list(n_donors=length(unique(info$donor)),n_pairs=nrow(results)))
