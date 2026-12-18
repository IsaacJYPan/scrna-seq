suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
source("scripts/prepare-hd-region.R")
ids <- sprintf("s_002um_%05d_%05d-1",rep(1:20,each=30),rep(1:30,20))
x <- matrix(1:6000,10,dimnames=list(paste0("g",1:10),ids))
x[1:5,3:5] <- 0
all_counts <- Matrix::Matrix(x,sparse=TRUE)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path, mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- rownames(all_counts)
features[["feature_type"]] <- rep("Gene Expression",10)
features[["genome"]] <- rep("human",10)
m[["barcodes"]] <- ids
m[["data"]] <- all_counts@x
m[["indices"]] <- all_counts@i
m[["indptr"]] <- all_counts@p
m[["shape"]] <- dim(all_counts)
h5$close_all()
csv <- tempfile(fileext=".csv")
write.csv(data.frame(barcode=rev(ids)),csv,row.names=FALSE)
region <- tempfile(fileext=".h5")
stain <- tempfile(fileext=".png")
disc <- function(x,y,r) outer((1:80-y)^2,(1:120-x)^2,"+")<=r^2
img <- disc(23,31,10)|disc(41,31,10)|disc(91,55,8)|disc(3,3,1)
png::writePNG(1*img,stain)
prepare_hd_region(path,csv,region,stain)
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=region))
obj <- readRDS(checkpoint)$global
run <- function(o){
  inputs <- list(analysis=o)
  params <- list("min-area"=10,"max-area"=150,threshold=.5,tolerance=1)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/visium-hd-watershed.R",envir=environment())
  out
}
z <- run(obj)
print(z$nuclei)
v <- z$analysis$segment_id
center <- v[c(216,221,413)]
print(center)
stopifnot(nrow(z$nuclei)==3,all(center>0),!anyDuplicated(center),v[1]==0,
          all(z$nuclei$area_um2>45 & z$nuclei$area_um2<85),
          inherits(try(run(obj[,-1]),silent=TRUE),"try-error"))
params <- list(assay="RNA",column="array_col",row="array_row",section="section",segment="segment_id",radius=0)
inputs <- list(analysis=z$analysis)
out <- list()
write_output <- function(name,value) out[[name]] <<- value
sys.source("trusted-methods/methods/visium-hd-segments.R",envir=environment())
stopifnot(out$summary$unassigned_umi==sum(x[,v==0]))
