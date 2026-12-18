# Two independent groups, unrestricted Dirichlet-multinomial concentrations.
meta <- inputs$analysis[[]]
cols <- c(params[["sample-column"]], params[["cluster-column"]], params[["condition-column"]])
donor <- params[["donor-column"]]
if (nzchar(donor)) cols <- c(cols, donor)
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Check distinct metadata columns.")
m <- data.frame(lapply(meta[cols], as.character))
if (anyNA(m) || any(!nzchar(trimws(unlist(m))))) stop("Missing design labels.")
names(m) <- c("sample", "type", "group", if (nzchar(donor)) "donor")
info <- unique(m[setdiff(names(m), "type")])
if (anyDuplicated(info$sample) || anyDuplicated(info$donor)) stop("Use one independent sample per donor.")
k <- length(unique(m$type))
if (k<2 || k>30 || nrow(info)>500) stop("Use 2 to 30 populations and at most 500 samples.")
groups <- split(seq_len(nrow(info)),info$group)
if (length(groups)!=2 || min(lengths(groups))<max(10,2*k))
  stop("Use two groups with at least ten donors and two donors per cell type in each.")
counts <- unclass(table(factor(m$sample,levels=info$sample),m$type))
info$cells <- rowSums(counts)
if (min(info$cells)<params[["min-cells"]]) stop("Insufficient sample depth.")
fit <- function(y) {
  if (any(colSums(y>0)<3)) stop("Each population must occur in at least three donors per arm.")
  f <- MGLM::MGLMfit(y,dist="DM",maxiters=300)
  a <- unname(f@estimate)
  if (f@iter>=300 || any(!is.finite(a)) || any(a<=0) || !is.finite(f@logL) ||
      sum(a)>1e7 || any(!is.finite(f@SE))) stop("Unstable DM fit. Check overdispersion and rare types.")
  list(alpha=a,ll=f@logL)
}
null <- fit(counts)
arms <- lapply(groups,function(i) fit(counts[i,,drop=FALSE]))
stat <- 2*(sum(vapply(arms,function(f) f$ll,numeric(1)))-null$ll)
if (stat < -1e-5) stop("Inconsistent likelihoods.")
stat <- max(0,stat)
results <- do.call(rbind,lapply(names(arms),function(g) {
  a <- arms[[g]]$alpha
  data.frame(group=g,population=colnames(counts),alpha=a,proportion=a/sum(a),
             dispersion=1/(1+sum(a)))
}))
write_output("results",results)
write_output("samples",info)
write_output("summary",list(n_samples=nrow(info),df=k,likelihood_ratio=stat,
                            p_value=stats::pchisq(stat,k,lower.tail=FALSE)))
