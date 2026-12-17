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
genes <- rownames(counts)[Matrix::rowSums(counts[,ref,drop=FALSE]>0)>=5 &
                         Matrix::rowSums(counts[,query,drop=FALSE])>0]
if (length(genes)<100 || length(genes)*length(roles)>3e7)
  stop("Use at least 100 shared expressed genes and at most 30 million gene-location entries.")
if (any(Matrix::colSums(counts[genes,,drop=FALSE])==0)) stop("Empty library after gene filtering.")
# Use internal codes to avoid Python category ordering and punctuation collisions.
codes <- sprintf("type%02d",seq_along(classes))
if (file.exists("/opt/cell2location/bin/python"))
  reticulate::use_python("/opt/cell2location/bin/python",required=TRUE)
models <- reticulate::import("cell2location.models",convert=FALSE)
torch <- reticulate::import("torch",convert=FALSE)
torch$set_num_threads(1L)
scvi <- reticulate::import("scvi",convert=FALSE)
scvi$settings$seed <- as.integer(seed)
anndata <- reticulate::import("anndata",convert=FALSE)
np <- reticulate::import("numpy",convert=FALSE)
ad <- function(ids) {
  x <- t(as.matrix(counts[genes,ids,drop=FALSE]))
  a <- anndata$AnnData(X=np$asarray(x,dtype="float32",order="C"))
  a$var_names <- genes
  a$obs_names <- ids
  a
}
a <- ad(ref)
a$obs["population"] <- codes[match(labels,classes)]
reg <- models$RegressionModel
reg$setup_anndata(a,labels_key="population")
fit <- reg(a)
train <- function(model,epochs,batch) {
  model$train(max_epochs=as.integer(epochs),batch_size=batch,train_size=1.0,accelerator="cpu",
              enable_progress_bar=FALSE,enable_checkpointing=FALSE)
  loss <- as.numeric(reticulate::py_to_r(model$history_[["elbo_train"]]$to_numpy()))
  if (!length(loss) || any(!is.finite(loss))) stop("Review unstable training loss.")
  data.frame(epoch=seq_along(loss),loss=loss)
}
reference_loss <- train(fit,params[["reference-epochs"]],min(512L,length(ref)))
a <- fit$export_posterior(a,sample_kwargs=list(num_samples=100L,batch_size=512L))
signatures <- a$varm[["means_per_cluster_mu_fg"]]
if (!identical(as.character(reticulate::py_to_r(fit$factor_names_)),codes)) stop("Unexpected reference factor order.")
signatures$columns <- codes
b <- ad(query)
model <- models$Cell2location
model$setup_anndata(b)
location <- model(b,cell_state_df=signatures,N_cells_per_location=as.numeric(params[["expected-cells"]]),
                  detection_alpha=as.numeric(params[["detection-alpha"]]))
spatial_loss <- train(location,params[["spatial-epochs"]],NULL)
b <- location$export_posterior(b,use_quantiles=TRUE,add_to_obsm=list("q05","q50","q95"))
extract <- function(q) {
  frame <- b$obsm[[paste0(q,"_cell_abundance_w_sf")]]
  if (!identical(unlist(reticulate::py_to_r(frame$index$to_list()),use.names=FALSE),query) ||
      !all(endsWith(unlist(reticulate::py_to_r(frame$columns$to_list()),use.names=FALSE),codes)))
    stop("Unexpected posterior labels.")
  x <- reticulate::py_to_r(frame$to_numpy())
  if (!identical(dim(x),c(length(query),length(classes))) || any(!is.finite(x)) || any(x<0))
    stop("Unstable abundance fit.")
  as.vector(t(x))
}
weights <- data.frame(spot=rep(query,each=length(classes)),cell_type=rep(classes,length(query)),
                      q05=extract("q05"),median=extract("q50"),q95=extract("q95"))
if (any(weights$q05>weights$median | weights$median>weights$q95)) stop("Invalid posterior quantiles.")
write_output("weights",weights)
write_output("training",rbind(data.frame(stage="reference",reference_loss),
                              data.frame(stage="spatial",spatial_loss)))
write_output("summary",list(n_spots=length(query),n_types=length(classes),n_genes=length(genes)))
