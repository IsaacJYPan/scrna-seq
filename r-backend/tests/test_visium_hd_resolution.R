suppressPackageStartupMessages(library(SeuratObject))
x <- matrix(c(1,0,1,0,0,0,0,2), 2, dimnames = list(c("A","B"), paste0("f",1:4)))
x <- cbind(x, x)
colnames(x) <- paste0("f", 1:8)
base <- matrix(1, 2, 10, dimnames = list(c("A","B"), c(colnames(x), "c1", "c2")))
obj <- CreateSeuratObject(base)
obj[["Spatial.008um"]] <- CreateAssay5Object(counts = x)
y <- matrix(c(2,2,2,2), 2, dimnames = list(c("B","A"), c("c1","c2")))
obj[["Spatial.016um"]] <- CreateAssay5Object(counts = y)
run <- function(coarse) {
  inputs <- list(analysis = obj)
  params <- list("fine-assay" = "Spatial.008um", "coarse-assay" = coarse, top = 100)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/visium-hd-resolution.R", envir = environment())
  out
}
r <- run("Spatial.016um")
stopifnot(r$summary$area_ratio == 1, r$summary$umi_ratio == 1, r$bins$empty_fraction[1] == .25,
          all(r$profiles$share_change_pp == 0), r$profiles$detection_change_pp[1] == 75)
stopifnot(grepl("distinct", tryCatch(run("Spatial.008um"), error = conditionMessage)))
ids <- sprintf("s_008um_%05d_%05d-1",rep(0:1,each=5),rep(0:4,2))
x <- matrix(1,3,10,dimnames=list(c("A","B","C"),ids))
x[1,] <- 0
x[1,c(1,5,10)] <- c(4,15,25)
run_pool <- function(mat) {
  inputs <- list(analysis=CreateSeuratObject(mat,assay="Spatial"))
  params <- list("source"="pool","fine-assay"="Spatial","coarse-assay"="ignored",top=10)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/visium-hd-resolution.R",envir=environment())
  out
}
z <- run_pool(x[,c(10:6,1:5)])
print(z$profiles)
stopifnot(z$summary$excluded_bins==2,z$summary$fine_bins==8,z$summary$coarse_bins==2,
          z$summary$area_ratio==1,z$summary$umi_ratio==1,z$profiles$coarse_umi[1]==4,
          z$profiles$detection_change_pp[1]==37.5,
          grepl("complete",tryCatch(run_pool(x[,1:5]),error=conditionMessage)))
colnames(x)[1] <- sub("008um","016um",ids[1])
stopifnot(grepl("barcodes",tryCatch(run_pool(x),error=conditionMessage)))
