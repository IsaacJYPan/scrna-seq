# SPOTlight seeded NMF on a shared-gene reference-query bundle.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(params[["role-column"]], params[["label-column"]])
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Choose distinct role and reference label columns.")
roles <- as.character(meta[[columns[1]]])
if (!setequal(roles, c("reference", "query"))) stop("Assign every cell to reference or query.")
ref <- rownames(meta)[roles == "reference"]
query <- rownames(meta)[roles == "query"]
labels <- as.character(meta[[columns[2]]][roles == "reference"])
if (anyNA(labels) || any(!nzchar(trimws(labels))) || length(unique(labels)) < 2) stop("Need complete reference labels for at least two classes.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
if (any(Matrix::colSums(counts) == 0)) stop("Remove empty cells before mapping.")
if (min(table(labels))<20 || length(unique(labels))>30 || length(query)<10 ||
    length(query)>20000 || length(ref)>10000 || nrow(counts)<100)
  stop("Check reference coverage, spot and label counts.")
set.seed(seed)
classes <- sort(unique(labels))
keys <- paste0("type",seq_along(classes))
group <- keys[match(labels,classes)]
selected <- unlist(lapply(split(seq_along(group),group),function(i) sample(i,min(length(i),100L))))
x <- counts[,ref[selected],drop=FALSE]
y <- counts[,query,drop=FALSE]
usable <- Matrix::rowSums(x>0)>=5 & Matrix::rowSums(y>0)>=2
if (sum(usable)<100 || sum(usable)*length(selected)>2e7) stop("Check expressed panel size and reference coverage.")
logx <- log1p(x %*% Matrix::Diagonal(x=10000/Matrix::colSums(x)))
scores <- scran::scoreMarkers(logx[usable,,drop=FALSE],groups=group[selected],
                              BPPARAM=BiocParallel::SerialParam())
markers <- do.call(rbind,lapply(keys,function(key) {
  m <- scores[[key]]
  idx <- which(is.finite(m$mean.AUC) & m$mean.AUC>.8)
  if (length(idx)<5) stop("Need five shared markers above mean AUC 0.8 per reference class.")
  take <- head(idx[order(-m$mean.AUC[idx])],50)
  data.frame(cluster=key,gene=rownames(m)[take],weight=m$mean.AUC[take])
}))
if (any(Matrix::colSums(y[unique(markers$gene),,drop=FALSE])==0))
  stop("At least one spot lacks marker counts.")
fit <- SPOTlight::SPOTlight(x=x,y=y,groups=group[selected],mgs=markers,threads=1,verbose=FALSE)
w <- as.matrix(fit$mat)
if (!setequal(rownames(w),query) || !setequal(colnames(w),keys) ||
    any(!is.finite(w)) || any(w<0) || any(abs(rowSums(w)-1)>1e-6) ||
    any(!is.finite(fit$res_ss))) stop("Invalid SPOTlight solution.")
markers$cluster <- classes[match(markers$cluster,keys)]
write_output("markers",markers)
write_output("weights",data.frame(spot=rep(query,each=length(keys)),population=rep(classes,length(query)),
                                  proportion=as.vector(t(w[query,keys,drop=FALSE]))))
write_output("summary",list(n_spots=length(query),n_types=length(keys),median_error=stats::median(fit$res_ss)))
