# Seurat LoadXenium feature type mapping. Report background controls separately.
analysis <- inputs$analysis
meta <- analysis[[]]
assays <- SeuratObject::Assays(analysis)
gene_assay <- if ("Xenium" %in% assays) "Xenium" else "RNA"
read_panel <- function(name) {
  if (!name %in% assays) stop("Missing Xenium assay: ", name)
  assay <- analysis[[name]]
  if (inherits(assay,"Assay5") && length(SeuratObject::Layers(assay,search="^counts"))!=1) {
    stop("Use one count layer per panel.")
  }
  x <- SeuratObject::LayerData(assay,layer="counts")
  if (!setequal(colnames(x),rownames(meta))) stop("Check barcode coverage for every assay.")
  values <- if (inherits(x,"sparseMatrix")) x@x else x
  if (any(!is.finite(values)) || any(values<0) || any(values!=floor(values))) stop("Raw integer counts required.")
  x[,rownames(meta),drop=FALSE]
}
genes <- read_panel(gene_assay)
probe <- read_panel("ControlProbe")
code <- read_panel("ControlCodeword")
col <- params[["field-column"]]
if (nzchar(col) && !col %in% names(meta)) stop("Missing field column.")
field <- if (nzchar(col)) as.character(meta[[col]]) else rep("all",nrow(meta))
if (anyNA(field) || any(!nzchar(trimws(field)))) stop("Incomplete field labels.")
g <- Matrix::colSums(genes)
p <- Matrix::colSums(probe)
cword <- Matrix::colSums(code)
new <- data.frame(xenium_probes=p,xenium_codewords=cword,row.names=rownames(meta))
if (any(names(new) %in% names(meta))) stop("Existing Xenium controls.")
analysis <- SeuratObject::AddMetaData(analysis,new)
summarize <- function(i) {
  data.frame(field=field[i[1]],cells=length(i),transcripts=sum(g[i]),probes=sum(p[i]),codewords=sum(cword[i]),
    mean_per_gene=mean(g[i])/nrow(genes),mean_per_probe=mean(p[i])/nrow(probe),
    mean_per_codeword=mean(cword[i])/nrow(code),control_only=sum(g[i]==0 & p[i]+cword[i]>0))
}
fields <- do.call(rbind,lapply(split(seq_along(field),field),summarize))
panel <- function(x,kind) data.frame(kind=kind,feature=rownames(x),counts=Matrix::rowSums(x),
                                      detected=Matrix::rowSums(x>0),row.names=NULL)
write_output("controls",rbind(panel(probe,"probe"),panel(code,"codeword")))
write_output("fields",fields)
write_output("analysis",analysis)
write_output("summary",list(n_cells=length(g),n_probes=nrow(probe),n_codewords=nrow(code),
                            n_control_only=sum(fields$control_only)))
