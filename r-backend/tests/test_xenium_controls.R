suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
ids <- paste0("cell",1:10)
x <- matrix(1,10,10,dimnames=list(paste0("f",1:10),ids))
x[1:5,1] <- 0
x[6,1] <- 10
x[8,10] <- 11
all_counts <- Matrix::Matrix(x,sparse=TRUE)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path, mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- rownames(all_counts)
features[["feature_type"]] <- rep(c("Gene Expression","Negative Control Probe","Negative Control Codeword"),c(5,2,3))
features[["genome"]] <- rep("human",10)
m[["barcodes"]] <- ids
m[["data"]] <- all_counts@x
m[["indices"]] <- all_counts@i
m[["indptr"]] <- all_counts@p
m[["shape"]] <- dim(all_counts)
h5$close_all()
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,Read10X_h5,checkpoint,single_input=path))
obj <- readRDS(checkpoint)$global
obj$field <- rep(c("one","two"),each=5)
run <- function(a,qc=FALSE) {
  inputs <- list(analysis=a)
  params <- list("field-column"="field","area-column"="","nucleus-column"="","min-counts"=1,"min-genes"=1)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  if (qc) sys.source("trusted-methods/methods/xenium-qc.R",envir=environment()) else
    sys.source("trusted-methods/methods/xenium-controls.R",envir=environment())
  out
}
z <- run(obj)
print(z$fields)
stopifnot(z$summary$n_control_only==1,z$fields$mean_per_probe[1]==1.9,
          z$fields$codewords[2]==25,z$analysis$xenium_codewords[10]==13,
          sum(z$controls$counts)==69,run(z$analysis,TRUE)$summary$n_empty==1,
          grepl("Existing",tryCatch(run(z$analysis),error=conditionMessage)))
obj[["ControlProbe"]] <- NULL
stopifnot(grepl("Missing",tryCatch(run(obj),error=conditionMessage)))
