suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
source("scripts/prepare-nichenet.R")
set.seed(180)
prior <- matrix(runif(3000),300,dimnames=list(paste0("G",1:300),paste0("L",1:10)))
# Synthetic edges isolate receptor filtering from activity scoring.
lr <- data.frame(from=colnames(prior),to=paste0("REC",seq_len(ncol(prior))))
genes <- unique(c(rownames(prior),lr$from,lr$to))
sample_id <- rep(1:12,each=60)
type <- rep(c("A","B","C"),240)
x <- matrix(rnbinom(length(genes)*720,mu=5,size=4),length(genes),dimnames=list(genes,paste0("c",1:720)))
x[lr$from[1],sample_id>6 & type=="A"] <- 70
x[lr$to[1],sample_id>6 & type=="B"] <- 60
top <- rownames(prior)[order(prior[,1],decreasing=TRUE)[1:15]]
x[top,sample_id>6 & type=="B"] <- x[top,sample_id>6 & type=="B"]+22
x[rownames(prior)[order(prior[,2],decreasing=TRUE)[1:15]],sample_id<=6 & type=="A"] <- 35
x[lr$from[2],sample_id<=6 & type=="B"] <- 60
x[lr$to[2],sample_id<=6 & type=="A"] <- 60
x[rownames(prior)[order(prior[,3],decreasing=TRUE)[1:15]],sample_id>6 & type=="C"] <- 35
lt_path <- tempfile()
lr_path <- tempfile()
weights_path <- tempfile()
saveRDS(list(lr_sig=transform(lr,weight=seq_len(nrow(lr))/nrow(lr))),weights_path)
saveRDS(prior,lt_path)
saveRDS(lr,lr_path)
capture <- function(i) {
  ids <- colnames(x)[sample_id==i]
  all_counts <- Matrix::Matrix(x[,ids],sparse=TRUE)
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
  if (i==2) {
    prepared <- tempfile(fileext=".h5")
    prepare_nichenet(path,lt_path,lr_path,prepared,weighted_rds=weights_path)
    path <- prepared
  }
  list(storage_key=path,donor_code=paste0("d",(i-1)%%6))
}
captures <- lapply(1:12,capture)
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
build <- function(items) {
  invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,dataset_inputs=items,
    sample_names=paste0("s",1:12),condition_names=rep(c("base","treated"),each=6)))
  readRDS(checkpoint)$global
}
a <- build(captures)
a$type <- type
run <- function(o,method="multinichenet-panel",mode="paired",reverse=FALSE) {
  inputs <- list(analysis=o)
  arms <- c("base","treated")
  if (reverse) arms <- rev(arms)
  params <- list("sample-column"="sample_id","donor-column"="donor_code","condition-column"="condition",
    "cell-type-column"="type",reference=arms[1],test=arms[2],receiver="B",direction="up",top=10,
    design=mode,"min-cells"=10,"min-fraction"=.1,fdr=.05,logfc=1)
  seed <- 1L
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source(paste0("trusted-methods/methods/communication-",method,".R"),envir=environment())
  out
}
z <- run(a,"nichenet-seurat")
print(z$summary)
stopifnot(z$activities$test_ligand[1]=="L1",z$activities$auroc[1]>.99,
          all(top %in% z$targets$target),all.equal(z$receptors$weight[z$receptors$ligand=="L1"],.1),
          nrow(z$resources)==3)
bad <- a
bad@misc$nichenet$weights <- NULL
stopifnot(inherits(try(run(bad,"nichenet-seurat"),silent=TRUE),"try-error"))
check_panel <- function(z) {
  print(z$summary)
  print(head(z$results[c("sender","receiver","group","ligand","prioritization_score")]))
  t <- subset(z$results,group=="treated" & sender=="A" & receiver=="B")
  stopifnot(nrow(t)>0,t$ligand[1]=="L1",is.finite(t$prioritization_score[1]),
            setequal(z$results$sender,c("A","B","C")),setequal(z$results$receiver,c("A","B","C")),
            setequal(z$specimens$sample,a$sample_id),nrow(z$targets)>0,nrow(z$de)>0)
}
check_panel(run(a))
stopifnot(inherits(try(run(a,mode="independent"),silent=TRUE),"try-error"),
          inherits(try(run(a[,61:720]),silent=TRUE),"try-error"))
a$donor_code <- a$sample_id
check_panel(run(a,mode="independent"))
