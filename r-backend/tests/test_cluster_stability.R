suppressPackageStartupMessages(library(SeuratObject))
set.seed(40)
obj <- CreateSeuratObject(matrix(1, 2, 100, dimnames = list(c("A","B"), paste0("c", 1:100))))
pc <- cbind(PC_1 = rep(c(0, 5), each = 50) + rnorm(100, sd = .01), PC_2 = rnorm(100, sd = .002))
rownames(pc) <- colnames(obj)
obj[["pca"]] <- CreateDimReducObject(pc, key = "PC_", assay = "RNA")
run <- function(hi) {
  inputs <- list(analysis = obj)
  seed <- 42
  params <- list(reduction = "pca", dims = 2, neighbors = 10,
                 "min-clusters" = 2, "max-clusters" = hi, iterations = 10)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/cluster-stability.R", envir = environment())
  out$results
}
r <- run(4)
stopifnot(nrow(r) == 3, r$median_ari[1] > .99, r$mean_silhouette[1] > .95,
          r$mean_purity[1] == 1, r$smallest_cluster[1] == 50,
          identical(r, run(4)), grepl("range", tryCatch(run(21), error = conditionMessage)))
