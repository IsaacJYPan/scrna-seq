analysis <- inputs$analysis
meta <- analysis[[]]
sample_col <- params[["sample-column"]]
if (!nzchar(sample_col) && "sample_id" %in% names(meta)) sample_col <- "sample_id"
if (nzchar(sample_col) && (!sample_col %in% names(meta) || anyNA(meta[[sample_col]]) ||
    length(unique(meta[[sample_col]])) != 1)) stop("Select one specimen before fitting.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth == 0)) stop("Empty RNA library.")
if (ncol(counts)<100 || ncol(counts)>5000) stop("Select 100 to 5000 cells.")
k <- params[["rank"]]
keep <- Matrix::rowSums(counts>0)>=10
x <- counts[keep,,drop=FALSE] %*% Matrix::Diagonal(x=10000/depth)
colnames(x) <- colnames(counts)
mu <- Matrix::rowMeans(x)
var <- Matrix::rowMeans(x^2)-mu^2
ids <- head(order(var/mu,decreasing=TRUE),params[["genes"]])
ids <- ids[var[ids]>1e-8]
if (length(ids)<5*k) stop("Insufficient variable genes for rank.")
a <- as.matrix(x[ids,,drop=FALSE])/sqrt(var[ids])
if (any(colSums(a)==0)) stop("Cells without selected genes. Increase the gene count.")
fit <- RcppML::nmf(a,k,tol=1e-5,maxit=500,seed=max(seed,1),verbose=FALSE)
if (!is.finite(fit$tol) || fit$tol>1e-5) stop("Fit did not converge. Try a lower rank.")
u <- t(fit$h*fit$d)
if (any(!is.finite(u)) || any(rowSums(u)<=0) || any(fit$d<=0)) stop("Degenerate factors.")
u <- u/rowSums(u)
colnames(u) <- colnames(fit$w) <- paste0("program",seq_len(k))
error <- sqrt(sum((a-fit$w %*% (fit$h*fit$d))^2)/sum(a^2))
write_output("usage",data.frame(cell=colnames(a),u))
write_output("loadings",data.frame(gene=rownames(a),fit$w))
write_output("summary",list(n_genes=nrow(a),n_cells=ncol(a),relative_error=error))
