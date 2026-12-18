# Reduced MultiNicheNet group prioritization, one directed population pair.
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
prior <- analysis@misc$nichenet
if (!isTRUE(prior$multi_sample)) stop("Prepare one multi-sample capture with matched NicheNet resources.")
if (any(depth==0)) stop("Empty RNA library.")
if (nrow(counts)*nrow(info)>1e7) stop("Reduce the sample matrix.")
estimate <- function(pop) {
  selected <- which(m$population==pop)
  index <- match(m$sample_id[selected],info$sample_id)
  n <- tabulate(index,nrow(info))
  if (any(n<params[["min-cells"]])) stop("Insufficient cells of each partner per sample.")
  map <- Matrix::sparseMatrix(i=selected,j=index,x=1,dims=c(ncol(counts),nrow(info)))
  bulk <- as.matrix(counts %*% map)
  colnames(bulk) <- info$sample_id
  y <- edgeR::DGEList(bulk)
  # MultiNicheNet expression processing uses all genes for TMM before the DE filter.
  log_cpm <- log2(edgeR::cpm(edgeR::calcNormFactors(y),log=FALSE)+1)
  group_means <- cbind(control=rowMeans(log_cpm[,info$treated==0,drop=FALSE]),
                       test=rowMeans(log_cpm[,info$treated==1,drop=FALSE]))
  keep <- edgeR::filterByExpr(y,design=design)
  if (sum(keep)<20) stop("Insufficient expressed genes for normalization.")
  y <- edgeR::calcNormFactors(y[keep,,keep.lib.sizes=FALSE])
  y <- edgeR::estimateDisp(y,design,robust=TRUE)
  model <- edgeR::glmQLFit(y,design,robust=TRUE)
  test <- edgeR::glmQLFTest(model,coef=ncol(design))$table
  test$fdr <- p.adjust(test$PValue,"BH")
  fractions <- as.matrix((counts[rownames(test),,drop=FALSE]>0)%*%map)
  list(test=test,n=n,log_cpm=log_cpm,expression=group_means,detected=sweep(fractions,2,n,"/")>=params[["min-fraction"]])
}
s <- estimate(sender)
r <- estimate(receiver)
pairs <- prior$network
pairs <- pairs[pairs$ligand %in% rownames(s$test) & pairs$receptor %in% rownames(r$test),,drop=FALSE]
treated <- info$treated==1
if (nrow(pairs)*nrow(info)>1e7 || !nrow(pairs)) stop("Check panel coverage and pair count.")
pairs$support <- rowMeans(s$detected[pairs$ligand,treated,drop=FALSE] &
                           r$detected[pairs$receptor,treated,drop=FALSE])
pairs <- pairs[pairs$support>=.5,,drop=FALSE]
background <- intersect(rownames(prior$scores),rownames(r$test))
targets <- r$test[background,]
positive <- targets$fdr<params[["fdr"]] & targets$logFC>=params[["logfc"]]
if (anyNA(positive) || length(background)<20 || sum(positive)<3 || sum(!positive)<10)
  stop("Require 20 background genes with three induced receiver targets and ten negatives.")
ligands <- unique(pairs$ligand)
if (length(ligands)<3) stop("Need three supported ligands.")
activity <- vapply(ligands,function(l) {
  potential <- prior$scores[background,l]
  if (stats::sd(potential)==0) stop("Remove invariant ligand scores.")
  pred <- ROCR::prediction(potential,as.integer(positive))
  pr <- ROCR::performance(pred,"prec","rec")
  precision <- pr@y.values[[1]]
  precision[is.na(precision)] <- 1
  caTools::trapz(pr@x.values[[1]],precision)-mean(positive)
},numeric(1))
q <- stats::quantile(activity,c(.01,.99))
if (diff(q)<=0) stop("Insufficient activity variation.")
scaled <- pmin(1,pmax(0,(activity-q[1])/diff(q)))+.001
# Rank unique partner genes before expanding to pairs.
rank_score <- function(x) {
  ranks <- rank(x,ties.method="average")
  ranks/max(ranks)
}
de_score <- function(test,genes) {
  d <- test[unique(genes),]
  signed <- -log10(pmax(.Machine$double.xmin,d$PValue))*sign(d$logFC)
  score <- (rank_score(d$logFC)+rank_score(signed))/2
  score[match(genes,unique(genes))]
}
pairs$ligand_de <- de_score(s$test,pairs$ligand)
pairs$receptor_de <- de_score(r$test,pairs$receptor)
pairs$corrected_aupr <- activity[pairs$ligand]
pairs$activity <- scaled[match(pairs$ligand,ligands)]
# Define the specificity universe explicitly as the two populations in both conditions.
specificity <- function(genes,selected) {
  values <- cbind(s$expression[genes,,drop=FALSE],r$expression[genes,,drop=FALSE])
  low <- apply(values,1,min)
  span <- apply(values,1,max)-low
  if (any(!is.finite(span) | span<=0)) stop("Constant expression across all population-condition means.")
  .001+(selected[genes,"test"]-low)/span
}
pairs$ligand_specificity <- specificity(pairs$ligand,s$expression)
pairs$receptor_specificity <- specificity(pairs$receptor,r$expression)
pairs$priority_four <- (pairs$ligand_de+pairs$receptor_de+pairs$support+pairs$activity)/4
pairs$priority <- (4*pairs$priority_four+pairs$ligand_specificity+pairs$receptor_specificity)/6
pairs$ligand_logFC <- s$test[pairs$ligand,"logFC"]
pairs$receptor_logFC <- r$test[pairs$receptor,"logFC"]
# MultiNicheNet sample table. Priority belongs to the group comparison.
selected <- head(pairs[order(-pairs$priority),],min(100L,floor(50000/nrow(info))))
if (!nrow(selected)) stop("Reduce the number of samples.")
products <- function(population,genes) {
  cells <- which(m$population==population)
  group <- match(m$sample_id[cells],info$sample_id)
  map <- Matrix::sparseMatrix(i=seq_along(cells),j=group,x=1/tabulate(group,nrow(info))[group],
                              dims=c(length(cells),nrow(info)))
  x <- counts[unique(genes),cells,drop=FALSE]
  # Cell library factors centered across the full capture set, as in logNormCounts.
  norm <- x %*% Matrix::Diagonal(x=mean(depth)/depth[cells])
  avg <- as.matrix((log1p(norm)/log(2)) %*% map)
  fraction <- as.matrix((x>0) %*% map)
  list(avg=avg[genes,,drop=FALSE],fraction=fraction[genes,,drop=FALSE])
}
lig <- products(sender,selected$ligand)
rec <- products(receiver,selected$receptor)
detail <- data.frame(ligand=rep(selected$ligand,each=nrow(info)),
                     receptor=rep(selected$receptor,each=nrow(info)),
                     sample_id=rep(info$sample_id,nrow(selected)),
                     group_priority=rep(selected$priority,each=nrow(info)))
add_product <- function(table,key,values) {
  centered <- values-rowMeans(values)
  spread <- apply(values,1,stats::sd)
  spread[spread==0] <- 1
  table[[key]] <- as.vector(t(values))
  table[[paste0(key,"_z")]] <- as.vector(t(centered/spread))
  table
}
detail <- add_product(detail,"average_product",lig$avg*rec$avg)
detail <- add_product(detail,"fraction_product",lig$fraction*rec$fraction)
detail <- add_product(detail,"pseudobulk_product",
                      s$log_cpm[selected$ligand,,drop=FALSE]*r$log_cpm[selected$receptor,,drop=FALSE])
write_output("specimens",detail)
write_output("results",pairs[order(-pairs$priority),])
write_output("targets",data.frame(gene=background,logFC=targets$logFC,FDR=targets$fdr,induced=positive))
write_output("samples",data.frame(info,sender_cells=s$n,receiver_cells=r$n))
write_output("resources",data.frame(resource=c("target_matrix","lr_network"),sha256=prior$sha256))
write_output("summary",list(n_samples=nrow(info),n_targets=sum(positive),n_pairs=nrow(pairs)))
