# Continuous anchor transfer from a held-out reference gene.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(params[["role-column"]],"projection_gene","projection_counts","reference_depth")
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Use a reference bundle with a projection gene.")
roles <- as.character(meta[[columns[1]]])
if (!setequal(roles, c("reference", "query"))) stop("Assign every cell to reference or query.")
if (min(table(roles)) < 100) stop("Use at least 100 cells in each role.")
ref <- rownames(meta)[roles == "reference"]
query <- rownames(meta)[roles == "query"]
gene <- unique(as.character(meta$projection_gene))
depth <- meta[ref,"reference_depth"]
raw <- meta[ref,"projection_counts"]
if (length(gene)!=1 || anyNA(gene) || !nzchar(gene) || !is.numeric(raw) || !is.numeric(depth) ||
    any(!is.finite(c(raw,depth))) || any(depth<=0 | raw<0 | raw>depth | raw!=floor(raw)) ||
    any(!is.na(meta[query,"projection_counts"]))) stop("Check reference-only gene counts and depth.")
signal <- matrix(log1p(10000*raw/depth),nrow=1,dimnames=list(gene,ref))
if (stats::sd(as.numeric(signal))<1e-8) stop("Constant reference signal.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
if (any(Matrix::colSums(counts) == 0)) stop("Remove empty cells before mapping.")
if (gene %in% rownames(counts)) stop("Exclude the projection gene before anchor fitting.")
set.seed(seed)
prepare <- function(ids) Seurat::NormalizeData(SeuratObject::CreateSeuratObject(counts[, ids, drop = FALSE]), verbose = FALSE)
reference <- prepare(ref)
target <- prepare(query)
dims <- seq_len(params[["dims"]])
reference <- Seurat::FindVariableFeatures(reference, nfeatures = min(2000, nrow(counts)), verbose = FALSE)
if (length(SeuratObject::VariableFeatures(reference)) <= length(dims)) stop("Too few reference features for PCA.")
reference <- Seurat::ScaleData(reference, verbose = FALSE)
reference <- Seurat::RunPCA(reference, npcs = length(dims), seed.use = seed, verbose = FALSE)
anchors <- Seurat::FindTransferAnchors(reference = reference, query = target, dims = dims,
  reference.reduction = "pca", verbose = FALSE)
pred <- Seurat::TransferData(anchorset=anchors,refdata=signal,dims=dims,verbose=FALSE)
estimate <- SeuratObject::GetAssayData(pred,layer="data")
if (!setequal(colnames(estimate),query) || nrow(estimate)!=1) stop("Incomplete query predictions.")
v <- as.numeric(estimate[1,query])
if (any(!is.finite(v)) || any(v<min(signal)-1e-6 | v>max(signal)+1e-6)) stop("Invalid prediction range.")
write_output("predictions",data.frame(cell=query,gene=gene,predicted_log_expression=v))
write_output("summary",list(n_reference=length(ref),n_query=length(query),mean_prediction=mean(v)))
