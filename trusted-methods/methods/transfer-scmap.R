# Consensus classification against a local reference using scmap-cluster.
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
if (min(table(labels))<20 || length(query)<10 || length(unique(labels))>100 ||
    nrow(counts)*length(ref)>2e7 || length(query)>20000) stop("Check reference class coverage and query size.")
if (any(c("scmap_label","scmap_similarity") %in% names(meta))) stop("Use the original unlabeled query.")
set.seed(seed)
prepare <- function(ids) {
  raw <- counts[,ids,drop=FALSE]
  normalized <- log1p(raw %*% Matrix::Diagonal(x=10000/Matrix::colSums(raw)))/log(2)
  colnames(normalized) <- ids
  SingleCellExperiment::SingleCellExperiment(assays=list(counts=raw,logcounts=normalized),
    rowData=data.frame(feature_symbol=rownames(raw),row.names=rownames(raw)))
}
classes <- sort(unique(labels))
keys <- paste0("type",seq_along(classes))
reference <- prepare(ref)
reference$label <- keys[match(labels,classes)]
detected <- Matrix::rowSums(counts[,ref,drop=FALSE]>0)
if (sum(detected>0 & detected<length(ref))<50) stop("Need at least 50 genes with variable detection.")
reference <- scmap::selectFeatures(reference,n_features=500,suppress_plot=TRUE)
reference <- scmap::indexCluster(reference,cluster_col="label")
index <- S4Vectors::metadata(reference)$scmap_cluster_index
if (nrow(index)<50 || any(!is.finite(as.matrix(index))) || any(apply(index,2,stats::sd)==0))
  stop("Check reference features and nonconstant centroids.")
result <- scmap::scmapCluster(prepare(query),index_list=list(local=index),threshold=params[["threshold"]])
assigned <- result$combined_labs
score <- as.numeric(result$scmap_cluster_siml[,1])
if (length(assigned)!=length(query) || length(score)!=length(query) ||
    !all(assigned %in% c(keys,"unassigned"))) stop("Invalid projection output.")
pred <- classes[match(assigned,keys)]
if (any(!is.finite(score[!is.na(pred)]))) stop("Nonfinite assigned similarities.")
analysis$scmap_label <- pred[match(rownames(meta),query)]
analysis$scmap_similarity <- score[match(rownames(meta),query)]
write_output("analysis",analysis)
write_output("predictions",data.frame(cell=query,prediction=pred,similarity=score,assigned=!is.na(pred)))
write_output("summary",list(n_features=nrow(index),n_query=length(query),n_assigned=sum(!is.na(pred))))
