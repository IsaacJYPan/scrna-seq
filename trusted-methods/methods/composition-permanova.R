# Sample-level Bray-Curtis distances on relative cell counts.
meta <- inputs$analysis[[]]
paired <- nzchar(params[["donor-column"]])
cols <- c("sample-column","cluster-column","condition-column",if (paired) "donor-column")
cols <- unlist(params[cols],use.names=FALSE)
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Check distinct design columns.")
m <- data.frame(lapply(meta[cols],as.character))
if (any(vapply(m,function(x) anyNA(x) || any(!nzchar(trimws(x))),logical(1)))) stop("Incomplete labels.")
names(m) <- c("id","type","group",if (paired) "donor")
info <- unique(m[setdiff(names(m),"type")])
if (anyDuplicated(info$id)) stop("Conflicting labels within specimen.")
if (nrow(info)>500 || nrow(info)*length(unique(m$type))>1e6) stop("Reduce sample or label count.")
info$group <- factor(info$group)
if (nlevels(info$group)<2 || min(table(info$group))<4) stop("Need at least four independent specimens per group.")
if (paired) {
  info$donor <- factor(info$donor)
  if (nlevels(info$group)!=2 || nlevels(info$donor)<6 || any(table(info$donor,info$group)!=1))
    stop("Supply at least six complete pairs, one specimen per donor and group.")
}
counts <- table(factor(m$id,levels=info$id),m$type)
info$cells <- rowSums(counts)
if (ncol(counts)<2 || min(info$cells)<params[["min-cells"]]) stop("Check cell coverage and labels.")
prop <- counts/info$cells
d <- vegan::vegdist(prop,method="bray")
if (!any(d>0)) stop("Identical compositions.")
set.seed(2026)
control <- permute::how(blocks=if (paired) info$donor else NULL,nperm=999)
perms <- permute::shuffleSet(nrow(info),nset=999,control=control)
fit <- if (paired) vegan::adonis2(d~donor+group,data=info,by="terms",permutations=perms) else
  vegan::adonis2(d~group,data=info,by="terms",permutations=perms)
effect <- fit["group",]
if (!is.finite(effect$F) || !is.finite(effect[["Pr(>F)"]]) || fit["Residual","SumOfSqs"]<=0)
  stop("Cannot estimate residual variation.")
spread <- vegan::betadisper(d,info$group,type="median",bias.adjust=TRUE)
info$distance_to_median <- unname(spread$distances)
means <- tapply(info$distance_to_median,info$group,mean)
write_output("dispersion",data.frame(group=names(means),mean_distance=as.numeric(means)))
write_output("samples",info)
write_output("summary",list(n_samples=nrow(info),permutations=nrow(perms),
  pseudo_f=effect$F,r_squared=effect$R2,p_value=effect[["Pr(>F)"]]))
