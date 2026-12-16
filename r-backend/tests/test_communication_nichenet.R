suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
source("scripts/prepare-nichenet.R")
set.seed(180)
prior <- matrix(runif(3000),300,dimnames=list(paste0("G",1:300),paste0("L",1:10)))
file <- Sys.getenv("NICHENET_TEST_MATRIX")
if (nzchar(file)) {
  stopifnot(digest::digest(file=file,algo="sha256")=="5259a92c35cc893780d630645e2d81692e4318e54693911b4afb852310e97be2")
  prior <- get(load(file))
}
# Synthetic edges isolate receptor filtering from activity scoring.
lr <- data.frame(from=colnames(prior),to=paste0("REC",seq_len(ncol(prior))))
if (identical(Sys.getenv("NICHENET_TEST_LINKS"),"cellchat")) {
  source("r-backend/tests/nichenet_links_fixture.R")
  lr <- curated_links(prior)
  prior <- prior[,lr$from,drop=FALSE]
}
genes <- unique(c(rownames(prior),lr$from,lr$to))
ids <- paste0("cell",1:40)
x <- matrix(1,length(genes),40,dimnames=list(genes,ids))
x[tail(lr$from,1),1:20] <- 0
x[lr$to[2],21:40] <- 0
all_counts <- Matrix::Matrix(x,sparse=TRUE)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path, mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- rownames(all_counts)
features[["feature_type"]] <- rep("Gene Expression",length(genes))
features[["genome"]] <- rep("human",length(genes))
m[["barcodes"]] <- ids
m[["data"]] <- all_counts@x
m[["indices"]] <- all_counts@i
m[["indptr"]] <- all_counts@p
m[["shape"]] <- dim(all_counts)
h5$close_all()
lt_path <- tempfile()
lr_path <- tempfile()
saveRDS(prior,lt_path)
saveRDS(lr,lr_path)
bundle <- tempfile(fileext=".h5")
prepare_nichenet(path,lt_path,lr_path,bundle)
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=bundle))
obj <- readRDS(checkpoint)$global
obj$type <- rep(c("A","B"),each=20)
response <- gsub("[_|]","-",rownames(prior)[order(prior[,1],decreasing=TRUE)[1:15]])
run <- function(o,genes=response,b="B") {
  inputs <- list(analysis=o)
  params <- list("cell-type-column"="type",sender="A",receiver=b,"min-cells"=10,
                 "min-fraction"=.1,genes=paste(genes,collapse=","))
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-nichenet.R",envir=environment())
  out
}
z <- run(obj)
print(head(z$activities,3))
print(z$summary)
stopifnot(z$summary$n_ligands==ncol(prior)-2,z$activities$ligand[1]==colnames(prior)[1],
          abs(z$activities$aupr_corrected[1]-(1-15/nrow(prior)))<1e-8,
          abs(z$activities$auroc[1]-1)<1e-8,
          !any(c(lr$from[2],tail(lr$from,1)) %in% z$activities$ligand),
          setequal(response,z$links$target[z$links$ligand==colnames(prior)[1]]),
          grepl("distinct",tryCatch(run(obj,b="A"),error=conditionMessage)),
          grepl("background",tryCatch(run(obj,response[1]),error=conditionMessage)))
obj@misc$nichenet <- NULL
stopifnot(grepl("Prepare",tryCatch(run(obj),error=conditionMessage)))
saveRDS(t(prior),lt_path)
stopifnot(inherits(try(prepare_nichenet(path,lt_path,lr_path,tempfile()),silent=TRUE),"try-error"))
upstream <- Sys.getenv("NICHENET_TEST_SOURCE")
if (nzchar(upstream)) {
  stopifnot(digest::digest(file=upstream,algo="sha256")=="8bbe379e4880ffd51b8fe29052b5ecbef254e17e42678e71817f37cd7a31389b")
  suppressPackageStartupMessages({library(dplyr);library(tidyr)})
  source(upstream)
  ref <- sapply(z$activities$ligand,function(g) {
    a <- classification_evaluation_continuous_pred(prior[,g],as.numeric(gsub("[_|]","-",rownames(prior)) %in% response))
    unlist(a[c("aupr","aupr_corrected","auroc","pearson")])
  })
  error <- max(abs(t(ref)-as.matrix(z$activities[,-1])))
  print(error)
  stopifnot(error<1e-10)
}
