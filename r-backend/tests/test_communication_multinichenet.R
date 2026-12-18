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
sample_id <- rep(1:12,each=60)
type <- rep(c("A","B"),360)
x <- matrix(rnbinom(length(genes)*720,mu=5,size=4),length(genes),dimnames=list(genes,paste0("c",1:720)))
x[lr$from[1],sample_id>6 & type=="A"] <- 70
x[lr$to[1],sample_id>6 & type=="B"] <- 60
top <- rownames(prior)[order(prior[,1],decreasing=TRUE)[1:15]]
x[top,sample_id>6 & type=="B"] <- x[top,sample_id>6 & type=="B"]+22
lt_path <- tempfile()
lr_path <- tempfile()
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
    prepare_nichenet(path,lt_path,lr_path,prepared)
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
run <- function(o,mode="paired",reverse=FALSE) {
  inputs <- list(analysis=o)
  arms <- c("base","treated")
  if (reverse) arms <- rev(arms)
  params <- list("sample-column"="sample_id","donor-column"="donor_code","condition-column"="condition",
    "cell-type-column"="type",reference=arms[1],test=arms[2],sender="A",receiver="B",
    design=mode,"min-cells"=10,"min-fraction"=.1,fdr=.05,logfc=1)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-multinichenet.R",envir=environment())
  out
}
stopifnot(isTRUE(a@misc$nichenet$multi_sample))
z <- run(a)
r <- z$results
print(head(r,3))
stopifnot(abs(r$ligand_specificity[1]-1.001)<1e-10,
          abs(r$receptor_specificity[1]-1.001)<1e-10,
          all(abs(r$priority-rowMeans(r[c("ligand_de","receptor_de","support","activity",
                                         "ligand_specificity","receptor_specificity")]))<1e-10))
print(z$summary)
detail <- z$specimens[1:12,]
i <- match(detail$sample_id,paste0("s",1:12))
avg <- function(g,p) {
  cells <- type==p
  depth <- colSums(x)[cells]
  tapply(log2(1+x[g,cells]*mean(colSums(x))/depth),sample_id[cells],mean)[i]
}
expected <- avg(lr$from[1],"A")*avg(lr$to[1],"B")
stopifnot(max(abs(detail$average_product-expected))<1e-9,
          max(abs(detail$average_product_z-as.numeric(scale(expected))))<1e-9,
          abs(sd(detail$pseudobulk_product_z)-1)<1e-9,
          all(detail$group_priority==r$priority[1]),
          nrow(z$specimens)==12*min(100,nrow(r)))
stopifnot(r$ligand[1]==lr$from[1],r$receptor[1]==lr$to[1],r$priority[1]>.99,
          abs(r$corrected_aupr[1]-(1-15/nrow(prior)))<1e-6,
          setequal(top,z$targets$gene[z$targets$induced]),
          grepl("unique donors",tryCatch(run(a,"independent"),error=conditionMessage)),
          grepl("complete donor",tryCatch(run(a[,61:720]),error=conditionMessage)),
          grepl("induced",tryCatch(run(a,reverse=TRUE),error=conditionMessage)))
a$donor_code <- a$sample_id
stopifnot(run(a,"independent")$results$ligand[1]==lr$from[1])
captures[[1]] <- captures[[2]]
stopifnot(grepl("exactly one capture",tryCatch(build(captures),error=conditionMessage)))
