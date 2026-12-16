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
source("scripts/prepare-xenium.R")
before <- tools::md5sum(path)
cells <- data.frame(cell_id=ids,x_centroid=seq_len(10),y_centroid=rep(c(1,2),5),cell_area=21:30,nucleus_area=5)
csv <- tempfile(fileext=".csv.gz")
con <- gzfile(csv,"wt")
write.csv(cells[10:1,],con,row.names=FALSE)
close(con)
bundle <- tempfile(fileext=".h5")
prepare_xenium(path,csv,bundle)
stopifnot(identical(before,tools::md5sum(path)),inherits(try(prepare_xenium(path,csv,bundle),silent=TRUE),"try-error"))
source("scripts/prepare-boundaries.R")
boundary <- do.call(rbind,lapply(10:1,function(i) {
  x <- c(0,2,2,0,0)
  y <- c(0,0,2,2,0)
  if (i==2) { x <- c(0,0,1,1,2,2); y <- c(0,2,2,1,1,0) }
  data.frame(cell_id=ids[i],vertex_x=x+20*i,vertex_y=y+10)
}))
load_cells <- function(d) {
  file <- tempfile(fileext=".csv")
  write.csv(d,file,row.names=FALSE)
  prepared <- tempfile(fileext=".h5")
  prepare_boundaries(bundle,file,prepared)
  checkpoint <- tempfile(fileext=".rds")
  p <- list(stopAfter="qc",minCells=0L,minFeatures=1L,applyQcFilter=FALSE)
  invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=prepared))
  readRDS(checkpoint)$global
}
run <- function(a,fill="disjoint") {
  inputs <- list(analysis=a)
  params <- list(tolerance=.2,fill=fill)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/xenium-morphology.R",envir=environment())
  out
}
a <- load_cells(boundary)
a$cell_area <- c(3,rep(4,7),8)
z <- run(a)
print(z$cells)
stopifnot(z$summary$n_review==1,z$summary$n_cells==9,all(z$cells$perimeter_um==8),
          z$cells$area_um2[1]==3,abs(z$cells$solidity[1]-3/3.5)<1e-8,
          all(z$cells$circularity[-1]==pi/4),all(z$cells$cell==ids[-1]))
bad <- a
v <- bad@misc$xenium_boundaries
i <- which(v[,1]==2)
v[i[c(2,3)],] <- v[i[c(3,2)],]
bad@misc$xenium_boundaries <- v
stopifnot(grepl("intersecting",tryCatch(run(bad),error=conditionMessage)),
          inherits(try(load_cells(subset(boundary,cell_id!="cell4")),silent=TRUE),"try-error"))
# A pair of disjoint 2 x 2 squares with centroids four micrometers apart.
parts <- transform(boundary,part_id="a")
extra <- transform(subset(parts,cell_id=="cell3"),part_id="b",vertex_x=vertex_x+4)
b <- load_cells(rbind(parts,extra[nrow(extra):1,]))
multi <- run(b)$cells
pair <- subset(multi,cell=="cell3")
stopifnot(nrow(pair)==1,pair$area_um2==8,pair$perimeter_um==16,
          abs(pair$center_x-63)<1e-9,abs(pair$center_y-11)<1e-9,
          abs(pair$solidity-2/3)<1e-9,abs(pair$moment_um2-14/3)<1e-9)
bad_part <- function(offset,scale=1) {
  broken <- b
  vertices <- b@misc$xenium_boundaries
  idx <- vertices[,4]==2
  vertices[idx,2] <- 60+offset+scale*(vertices[idx,2]-64)
  vertices[idx,3] <- 11+scale*(vertices[idx,3]-11)
  broken@misc$xenium_boundaries <- vertices
  tryCatch(run(broken),error=conditionMessage)
}
stopifnot(grepl("touch",bad_part(2)),grepl("cross",bad_part(1)),
          grepl("Nested",bad_part(.5,.25)))
# Subtract an inner unit square, independent of ring winding or order.
hole <- transform(extra,vertex_x=61+(vertex_x-65)/2,vertex_y=11+(vertex_y-11)/2)
for (p in list(hole,hole[nrow(hole):1,])) {
  donut <- load_cells(rbind(p,parts))
  stopifnot(inherits(try(run(donut),silent=TRUE),"try-error"))
  shape <- subset(run(donut,"even-odd")$cells,cell=="cell3")
  stopifnot(shape$area_um2==3,shape$perimeter_um==12,shape$solidity==.75,
            abs(shape$moment_um2-5/6)<1e-9)
}
island <- transform(hole,part_id="c",vertex_x=61+(vertex_x-61)/2,vertex_y=11+(vertex_y-11)/2)
shape <- subset(run(load_cells(rbind(parts,hole,island)),"even-odd")$cells,cell=="cell3")
stopifnot(shape$area_um2==3.25,shape$perimeter_um==14)
