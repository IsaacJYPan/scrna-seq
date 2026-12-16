# scRepertoire clonalProportion on assigned cells, independently per specimen.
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
if (length(groups)>500) stop("Select at most 500 specimens.")
summarize <- function(idx) {
  used <- idx[assigned[idx]]
  if (length(used)<params[["min-cells"]]) stop("Too few assigned cells in one or more samples.")
  size <- sort(as.numeric(table(clone[used])),decreasing=TRUE)
  share <- size/sum(size)
  rank <- seq_along(size)
  data.frame(sample=sample[idx[1]],cells=length(idx),assigned=length(used),clonotypes=length(size),
             singleton_share=sum(share[size==1]),largest_share=max(share),
             ranks_1_10=sum(share[rank<=10]),ranks_11_100=sum(share[rank>10 & rank<=100]),
             ranks_101_1000=sum(share[rank>100 & rank<=1000]),remaining=sum(share[rank>1000]),
             inverse_simpson=1/sum(share^2))
}
result <- do.call(rbind,lapply(groups,summarize))
write_output("samples",result)
write_output("summary",list(n_samples=nrow(result),n_assigned=sum(assigned),n_excluded=sum(!assigned)))
