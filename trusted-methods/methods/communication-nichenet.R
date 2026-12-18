# NicheNet single-ligand evaluation for a prespecified receiver response.
obj <- inputs$analysis
prior <- obj@misc$nichenet
if (isTRUE(prior$multi_sample)) stop("Use a single capture for single-ligand activity.")
if (is.null(prior)) stop("Prepare one capture with the matched NicheNet resources.")
m <- obj[[]]
column <- params[["cell-type-column"]]
if (!column %in% names(m)) stop("Select labeled populations.")
types <- as.character(m[[column]])
arms <- c(params[["sender"]],params[["receiver"]])
if (anyNA(types) || anyDuplicated(arms) || any(table(factor(types,levels=arms))<params[["min-cells"]]))
  stop("Use two distinct populations with enough cells.")
x <- SeuratObject::LayerData(obj,assay="RNA",layer="counts")
if (!identical(colnames(x),rownames(m))) stop("Use one RNA capture.")
expressed <- function(label) {
  seen <- Matrix::rowMeans(x[,types==label,drop=FALSE]>0)
  rownames(x)[seen>=params[["min-fraction"]]]
}
sender <- expressed(arms[1])
receiver <- expressed(arms[2])
lr <- prior$network
lr <- lr[lr$ligand %in% sender & lr$receptor %in% receiver,,drop=FALSE]
background <- intersect(rownames(prior$scores),receiver)
genes <- unique(trimws(strsplit(params[["genes"]],",",fixed=TRUE)[[1]]))
positive <- background %in% genes
if (length(background)<20 || sum(positive)<3 || sum(!positive)<10)
  stop("Require 20 background targets, three response genes and ten negatives.")
scores <- prior$scores[background,unique(lr$ligand),drop=FALSE]
if (ncol(scores)<2) stop("Insufficient expressed ligand-receptor pairs.")
scores <- scores[,apply(scores,2,stats::sd)>0,drop=FALSE]
if (ncol(scores)<2) stop("Insufficient variable ligand predictions.")
activity <- function(potential) {
  prediction <- ROCR::prediction(potential,as.integer(positive))
  pr <- ROCR::performance(prediction,"prec","rec")
  precision <- pr@y.values[[1]]
  precision[is.na(precision)] <- 1
  aupr <- caTools::trapz(pr@x.values[[1]],precision)
  c(aupr=aupr,aupr_corrected=aupr-mean(positive),
    auroc=ROCR::performance(prediction,"auc")@y.values[[1]],pearson=stats::cor(potential,positive))
}
results <- data.frame(ligand=colnames(scores),t(vapply(seq_len(ncol(scores)),function(i)
  activity(scores[,i]),numeric(4))),row.names=NULL)
results <- results[order(-results$aupr_corrected,results$ligand),]
links <- do.call(rbind,lapply(head(results$ligand,20),function(ligand) {
  values <- scores[positive,ligand]
  i <- head(order(values,decreasing=TRUE),20)
  data.frame(ligand=ligand,target=names(values)[i],potential=unname(values[i]))
}))
write_output("activities",results)
write_output("links",links)
write_output("pairs",lr[lr$ligand %in% results$ligand,,drop=FALSE])
write_output("resources",data.frame(resource=c("target_matrix","lr_network"),sha256=prior$sha256))
write_output("summary",list(n_ligands=nrow(results),n_background=length(background),
  n_response=sum(positive),n_unmatched=sum(!genes %in% background)))
