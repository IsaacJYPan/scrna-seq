meta <- inputs$analysis[[]]
col <- params[["sample-column"]]
clone_col <- params[["clone-column"]]
if (!nzchar(col) && "sample_id" %in% names(meta)) col <- "sample_id"
if (!clone_col %in% names(meta) || clone_col==col || (nzchar(col) && !col %in% names(meta))) stop("Check sample and clonotype columns.")
sample <- if (nzchar(col)) as.character(meta[[col]]) else rep("specimen",nrow(meta))
if (anyNA(sample) || any(!nzchar(trimws(sample)))) stop("Missing sample IDs.")
clone <- trimws(as.character(meta[[clone_col]]))
assigned <- !is.na(clone) & nzchar(clone) & !tolower(clone) %in% c("na","none","unassigned","unknown")
if (any(startsWith(clone[assigned],"TCR-")) && any(startsWith(clone[assigned],"BCR-"))) stop("Choose one immune lineage.")
groups <- split(seq_len(nrow(meta)),sample)
if (length(groups)>100 || nrow(meta)>200000) stop("Select up to 100 specimens and 200000 cells.")
coverage <- params[["coverage"]]
freq <- lapply(groups,function(i) {
  counts <- as.numeric(table(clone[i[assigned[i]]]))
  if (sum(counts)<30 || length(counts)<2 || all(counts==1))
    stop("Each specimen needs 30 assigned cells, two clonotypes and at least one repeated clone.")
  counts
})
# Use internal sample IDs so user labels cannot affect downstream grouping.
names(freq) <- paste0("sample",seq_along(groups))
info <- iNEXT::DataInfo(freq,datatype="abundance")
if (any(info$SC<coverage)) stop("Coverage requires extrapolation. Choose a lower common coverage.")
est <- iNEXT::estimateD(freq,q=0:2,base="coverage",level=coverage,nboot=0)
i <- match(est$Assemblage,names(freq))
if (anyNA(i) || nrow(est)!=3*length(groups) || any(!is.finite(est$qD)) ||
    any(abs(est$SC-coverage)>.001) || any(est$m<2 | est$m>info$n[i]+.001))
  stop("Coverage is not reachable by interpolation for every sample.")
results <- data.frame(sample=names(groups)[i],assigned=info$n[i],observed_coverage=info$SC[i],
                      estimated_cells=est$m,coverage=est$SC,order=est$Order.q,diversity=est$qD)
write_output("results",results)
write_output("summary",list(n_samples=length(groups),coverage=coverage,n_assigned=sum(assigned)))
