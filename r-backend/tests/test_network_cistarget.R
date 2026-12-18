suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
set.seed(76)
genes <- paste0("G",1:30)
r <- t(replicate(200,sample(0:999,30)))
r[1,] <- c(0:19,510:519)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path,mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- genes
features[["feature_type"]] <- rep("Gene Expression",30)
features[["genome"]] <- rep("human",30)
m[["barcodes"]] <- paste0("c",1:50)
m[["data"]] <- rpois(1500,10)
m[["indices"]] <- rep(0:29,50)
m[["indptr"]] <- seq(0L,1500L,30L)
m[["shape"]] <- c(30L,50L)
g <- m$create_group("cairn_cistarget_v1")
g[["genes"]] <- genes
g[["motifs"]] <- paste0("M",1:200)
g[["direct"]] <- as.integer(1:200==1)
g[["universe"]] <- 1000L
g[["sha256"]] <- strrep("a",64)
g[["ranks"]] <- r
h5$close_all()
if(nzchar(Sys.getenv("CIS_BUNDLE"))) path <- Sys.getenv("CIS_BUNDLE")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
checkpoint <- tempfile(fileext=".rds")
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=path))
a <- readRDS(checkpoint)$global
run <- function(o){
  inputs <- list(analysis=o)
  params <- list(nes=3)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/network-cistarget.R",envir=environment())
  out
}
z <- run(a)
print(head(z$motifs,2))
stopifnot(z$summary$n_targets==20,z$summary$n_enriched==1,
          abs(z$motifs$auc[1]-sum(31:50)/1500)<1e-9,z$motifs$rank_at_max[1]==19,
          setequal(z$targets$gene[z$targets$support>0],genes[1:20]))
a@misc$cis_prior$direct <- 1:200==2
stopifnot(run(a)$summary$n_targets==0)
a@misc$cis_prior <- NULL
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
