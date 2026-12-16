# Unsupervised MetaNeighbor reciprocal cross-study voting.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(params[["study-column"]],params[["cell-type-column"]])
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Use separate cohort and population columns.")
study <- as.character(meta[[columns[1]]])
label <- as.character(meta[[columns[2]]])
if (anyNA(c(study,label)) || any(!nzchar(trimws(c(study,label)))) || length(unique(study))!=2)
  stop("Use exactly two independent datasets and complete annotations.")
pair <- unique(data.frame(study,label))
pair$key <- paste0("S",match(pair$study,unique(study)),"|L",match(pair$label,unique(label)))
s <- paste0("S",match(study,unique(study)))
l <- paste0("L",match(label,unique(label)))
if (min(table(pair$study))<2 || nrow(pair)>100 || min(table(paste(s,l)))<20)
  stop("Use at least two populations per dataset with 20 cells each and up to 100 study-label pairs.")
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
if (prod(as.numeric(dim(counts)))>5e7) stop("Select up to 50 million gene-cell pairs.")
x <- log1p(counts %*% Matrix::Diagonal(x=10000/depth))
colnames(x) <- colnames(counts)
x <- x[,rownames(meta),drop=FALSE]
keep <- Matrix::rowSums(x[,s=="S1",drop=FALSE]>0)>=10 & Matrix::rowSums(x[,s=="S2",drop=FALSE]>0)>=10
if (sum(keep)<200) stop("Need 200 shared expressed genes.")
se <- SummarizedExperiment::SummarizedExperiment(assays=list(data=as.matrix(x[keep,,drop=FALSE])))
genes <- MetaNeighbor::variableGenes(dat=se,exp_labels=s)
if (length(genes)<10) stop("Too few shared variable genes for voting.")
scores <- MetaNeighbor::MetaNeighborUS(var_genes=genes,dat=se,study_id=s,cell_type=l,fast_version=TRUE)
a <- pair[pair$study==study[1],]
b <- pair[pair$study!=study[1],]
mat <- scores[a$key,b$key,drop=FALSE]
if (any(!is.finite(mat))) stop("Nonfinite votes. Inspect cell and gene variability.")
index <- which(matrix(TRUE,nrow(mat),ncol(mat)),arr.ind=TRUE)
best <- function(z) z==max(z) & sum(z==max(z))==1
mutual <- t(apply(mat,1,best)) & apply(mat,2,best)
results <- data.frame(study_a=a$study[index[,1]],label_a=a$label[index[,1]],
                      study_b=b$study[index[,2]],label_b=b$label[index[,2]],
                      auroc=as.numeric(mat),reciprocal=as.vector(mutual))
write_output("results",results[order(-results$auroc),])
write_output("genes",data.frame(gene=genes))
write_output("summary",list(n_cells=nrow(meta),n_genes=length(genes),n_matches=sum(mutual)))
