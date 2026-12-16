# cisTarget recovery AUC and exact iCisTarget leading edge for one module.
obj <- inputs$analysis
db <- obj@misc$cis_prior
if (is.null(db)) stop("Attach one module and its full motif background before upload.")
r <- db$ranks
if (!all(colnames(r) %in% rownames(obj[["RNA"]]))) stop("Keep all module genes through QC.")
cutoff <- round(.05*db$universe)
auc <- rowMeans(pmax(cutoff-r,0))/cutoff
if (stats::sd(auc)==0) stop("No variation in motif recovery.")
nes <- (auc-mean(auc))/stats::sd(auc)
selected <- which(db$direct & nes>=params[["nes"]])
if (length(selected)>100) stop("Review direct annotations and use a more restrictive NES threshold.")
# Accumulate recovery curves in blocks rather than storing all motif-by-rank counts.
limit <- min(db$universe,5000)-1L
curve <- function(x) cumsum(tabulate(pmax(1,x),nbins=limit))
tot <- sq <- numeric(limit)
for (start in seq(1,nrow(r),by=100)) {
  i <- start:min(nrow(r),start+99)
  block <- vapply(i,function(j) curve(r[j,]),numeric(limit))
  tot <- tot+rowSums(block)
  sq <- sq+rowSums(block^2)
}
m <- nrow(r)
baseline <- tot/m+2*sqrt(pmax(0,(sq-tot^2/m)/(m-1)))
hits <- matrix(FALSE,length(selected),ncol(r))
peak <- rep(NA_integer_,m)
for (k in seq_along(selected)) {
  i <- selected[k]
  peak[i] <- which.max(curve(r[i,])-baseline)
  hits[k,] <- r[i,]<=peak[i]
}
motifs <- data.frame(motif=rownames(r),direct=db$direct,auc=auc,nes=nes,rank_at_max=peak)
targets <- data.frame(gene=colnames(r),support=colSums(hits))
write_output("motifs",motifs[order(-nes),])
write_output("targets",targets[order(-targets$support),])
write_output("database",data.frame(sha256=db$hash,universe=db$universe,auc_cutoff=cutoff))
write_output("summary",list(n_motifs=m,n_enriched=length(selected),n_targets=sum(targets$support>0)))
