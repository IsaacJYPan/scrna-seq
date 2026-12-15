suppressPackageStartupMessages(library(Seurat))
set.seed(53)
x <- matrix(rpois(400*600, 2), 400, dimnames = list(paste0("G",1:400), paste0("bin",1:600)))
a <- seq_len(ncol(x)) %% 2 == 0
x[1:80,a] <- x[1:80,a] + 8
x[81:160,!a] <- x[81:160,!a] + 8
obj <- CreateSeuratObject(x, assay = "Spatial.008um")
run <- function(size) {
  inputs <- list(analysis = obj)
  seed <- 1
  params <- list(assay = "Spatial.008um", dims = 10, "sketch-size" = size, resolution = .3)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/visium-hd-sketch.R", envir = environment())
  out
}
out <- run(200)
pred <- out$analysis$hd_cluster
stopifnot(length(pred) == 600, out$summary$n_sampled == 200,
          sum(apply(table(pred,a), 1, max)) > 570, sum(out$clusters$bins) == 600,
          grepl("smaller", tryCatch(run(600), error = conditionMessage)))
