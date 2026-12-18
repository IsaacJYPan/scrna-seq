# CellPhoneDB-style label permutations using offline CellChat secreted interactions.
analysis <- inputs$analysis
meta <- analysis[[]]
sample_col <- params[["sample-column"]]
if (!nzchar(sample_col) && "sample_id" %in% names(meta)) sample_col <- "sample_id"
type_col <- params[["cell-type-column"]]
if (!type_col %in% names(meta) || (nzchar(sample_col) && !sample_col %in% names(meta)) ||
    type_col == sample_col) stop("Check sample and cell type columns.")
samples <- if (nzchar(sample_col)) as.character(meta[[sample_col]]) else rep("specimen", nrow(meta))
types <- as.character(meta[[type_col]])
if (anyNA(c(samples,types)) || any(!nzchar(trimws(c(samples,types))))) stop("Missing sample or type.")
if (length(unique(samples))!=1) stop("Select a single specimen for cell label permutations.")
sizes <- table(samples, types)
sender <- params[["sender"]]
receiver <- params[["receiver"]]
if (ncol(sizes) < 2 || !all(c(sender, receiver) %in% colnames(sizes)) ||
    any(sizes < params[["min-cells"]])) stop("Need common cell types with enough cells in every sample.")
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
pairs <- unique(db$interaction[db$interaction$annotation=="Secreted Signaling",c("ligand","receptor")])
parts <- function(name) {
  if (!name %in% rownames(db$complex)) return(name)
  v <- as.character(unlist(db$complex[name,,drop=FALSE],use.names=FALSE))
  unique(v[!is.na(v) & nzchar(v)])
}
subunits <- lapply(unique(c(as.character(pairs$ligand),as.character(pairs$receptor))),parts)
names(subunits) <- unique(c(as.character(pairs$ligand),as.character(pairs$receptor)))
complete <- names(subunits)[vapply(subunits,function(g) length(g)>0 && all(g %in% rownames(counts)),logical(1))]
pairs <- pairs[pairs$ligand %in% complete & pairs$receptor %in% complete,,drop=FALSE]
if (!nrow(pairs)) stop("No complete measured interactions. Check species and feature names.")
left <- subunits[as.character(pairs$ligand)]
right <- subunits[as.character(pairs$receptor)]
genes <- unique(unlist(c(left,right),use.names=FALSE))
raw <- counts[genes,,drop=FALSE]
expr <- log1p(raw %*% Matrix::Diagonal(x=10000/depth))
# Each row holds one partner's component indices. Repeating a subunit
# pads a row without changing its minimum expression.
indices <- function(sets) {
  width <- max(lengths(sets))
  matrix(unlist(lapply(sets,function(g) rep(match(g,genes),length.out=width))),ncol=width,byrow=TRUE)
}
L <- indices(left)
R <- indices(right)
limiting <- function(v,index) {
  out <- v[index[,1]]
  if (ncol(index)>1) for (j in 2:ncol(index)) out <- pmin(out,v[index[,j]])
  as.numeric(out)
}
from <- which(types==sender)
to <- which(types==receiver)
lf <- limiting(Matrix::rowMeans(raw[,from,drop=FALSE]>0),L)
rf <- limiting(Matrix::rowMeans(raw[,to,drop=FALSE]>0),R)
minimum <- params[["min-fraction"]]
eligible <- lf>=minimum & rf>=minimum & lf>0 & rf>0
if (!any(eligible)) stop("No pairs pass the subunit detection filter.")
B <- params[["permutations"]]
if (B*as.double(Matrix::nnzero(expr))>2e9) stop("Reduce cell count or permutation count.")
score <- function(ordering) {
  a <- Matrix::rowMeans(expr[,ordering[from],drop=FALSE])
  b <- Matrix::rowMeans(expr[,ordering[to],drop=FALSE])
  (limiting(a,L)+limiting(b,R))/2
}
observed <- score(seq_along(types))
exceed <- numeric(nrow(pairs))
set.seed(seed)
for (i in seq_len(B)) {
  permuted <- score(sample.int(length(types)))
  exceed <- exceed + (permuted >= observed-1e-12)
}
p <- (1+exceed)/(B+1)
p[!eligible] <- 1
results <- data.frame(ligand=pairs$ligand,receptor=pairs$receptor,
          ligand_genes=vapply(left,paste,"",collapse="+"),receptor_genes=vapply(right,paste,"",collapse="+"),
          ligand_fraction=lf,receptor_fraction=rf,eligible=eligible,mean_expression=observed,
          p_value=p,FDR=stats::p.adjust(p,"BH"),row.names=NULL)
write_output("results",results[order(results$FDR,results$p_value,-observed),])
write_output("summary",list(n_pairs=nrow(pairs),n_eligible=sum(eligible),n_significant=sum(results$FDR<.05)))
