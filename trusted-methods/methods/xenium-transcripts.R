# The import preserves section totals only for an intact capture.
obj <- inputs$analysis
m <- obj[[]]
u <- obj@misc$xenium_unassigned
if (length(u)!=3 || u[3]!=nrow(m) || !all(c("gene_calls","gene_q20","nuclear_q20") %in% names(m)))
  stop("Use a complete Xenium section prepared with transcripts and no filtering.")
x <- SeuratObject::LayerData(obj,assay="RNA",layer="counts")
if (!identical(colnames(x),rownames(m)) || any(Matrix::colSums(x)!=m$gene_q20))
  stop("Retain all RNA counts.")
n <- sum(m$gene_calls)+u[1]
high <- sum(m$gene_q20)+u[2]
if (sum(m$gene_q20)==0) stop("No assigned Q20 molecules.")
ratio <- function(a,b) ifelse(b>0,a/b,NA_real_)
cells <- data.frame(cell=rownames(m),calls=m$gene_calls,q20=m$gene_q20,nuclear=m$nuclear_q20,
                    q20_fraction=ratio(m$gene_q20,m$gene_calls),
                    nuclear_fraction=ratio(m$nuclear_q20,m$gene_q20))
write_output("cells",cells)
write_output("summary",list(n_calls=n,q20_fraction=high/n,assignment_fraction=sum(m$gene_q20)/high,
                           nuclear_fraction=sum(m$nuclear_q20)/sum(m$gene_q20)))
