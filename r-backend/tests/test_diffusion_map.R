suppressPackageStartupMessages(library(SeuratObject))
set.seed(40)
obj <- CreateSeuratObject(matrix(1, 2, 100, dimnames = list(c("A","B"), paste0("c", 1:100))))
pc <- cbind(PC_1 = seq(0, 1, length.out = 100), PC_2 = rnorm(100, sd = .002))
rownames(pc) <- colnames(obj)
obj[["pca"]] <- CreateDimReducObject(pc, key = "PC_", assay = "RNA")
run <- function(object, k = 15) {
  inputs <- list(analysis = object)
  seed <- 1
  params <- list(reduction = "pca", dims = 2, neighbors = k, components = 3)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/diffusion-map.R", envir = environment())
  out
}
out <- run(obj)
dc <- Embeddings(out$analysis[["diffusion"]])
stopifnot(abs(cor(dc[,1], pc[,1])) > .95, identical(rownames(dc), colnames(obj)),
  ncol(dc) == 3, all(diff(out$spectrum$eigenvalue) <= 0),
  grepl("neighbor", tryCatch(run(obj, 100), error = conditionMessage)),
  grepl("already", tryCatch(run(out$analysis), error = conditionMessage)))
