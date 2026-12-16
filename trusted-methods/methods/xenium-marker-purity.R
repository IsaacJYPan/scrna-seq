# Marco Salas et al. directed co-expression negative marker purity.
obj <- inputs$analysis
meta <- obj[[]]
if (!"role" %in% names(meta) || !setequal(as.character(meta$role),c("reference","query")) ||
    min(table(as.character(meta$role)))<50) stop("Use reference and spatial query roles with at least 50 cells each.")
if (!"RNA" %in% SeuratObject::Assays(obj)) stop("Require the joined RNA assay.")
assay <- obj[["RNA"]]
if (length(SeuratObject::Layers(assay,search="^counts"))!=1) stop("Use one shared count layer.")
x <- SeuratObject::LayerData(assay,layer="counts")
if (!setequal(colnames(x),rownames(meta))) stop("Check barcode alignment.")
v <- if (inherits(x,"sparseMatrix")) x@x else x
if (any(!is.finite(v)) || any(v<0 | v!=floor(v))) stop("Use raw counts.")
x <- x[,rownames(meta),drop=FALSE]
if (any(Matrix::colSums(x)==0)) stop("Exclude empty libraries.")
ref <- x[,meta$role=="reference",drop=FALSE]>0
query <- x[,meta$role=="query",drop=FALSE]>0
keep <- pmin(Matrix::rowSums(ref),Matrix::rowSums(query))>=params[["min-positive"]]
if (sum(keep)<2 || sum(keep)>2000) stop("Require two to 2000 genes detected in enough cells of both assays.")
conditional <- function(z) {
  z <- z[keep,,drop=FALSE]*1
  sweep(as.matrix(Matrix::tcrossprod(z)),2,Matrix::rowSums(z),"/")
}
a <- conditional(ref)
b <- conditional(query)
mask <- a<.05
if (!any(mask)) stop("No negative marker pairs in this reference.")
delta <- pmax(b[mask]-a[mask],0)
index <- which(mask,arr.ind=TRUE)
top <- head(order(delta,decreasing=TRUE),params[["top"]])
pairs <- data.frame(conditioning=colnames(a)[index[top,2]],detected=rownames(a)[index[top,1]],
                    reference=a[mask][top],query=b[mask][top],excess=delta[top])
n <- colSums(mask)
excess <- b-a
excess[!mask | excess<0] <- 0
genes <- data.frame(gene=colnames(a),negative_pairs=n,reference_cells=Matrix::rowSums(ref)[keep],
                    query_cells=Matrix::rowSums(query)[keep],purity=ifelse(n>0,1-colSums(excess)/n,NA_real_))
write_output("pairs",pairs)
write_output("genes",genes)
write_output("summary",list(n_genes=sum(keep),n_pairs=length(delta),purity=1-mean(delta)))
