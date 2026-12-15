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
