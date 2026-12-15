suppressPackageStartupMessages(library(SeuratObject))
set.seed(123)
x <- matrix(rpois(500*200, rep(seq(1,20,length.out = 500), 200)), 500,
            dimnames = list(paste0("G",1:500), paste0("c",1:200)))
x[1, seq(2,200,2)] <- 200
x[2, 101:200] <- 200
obj <- CreateSeuratObject(x)
obj$donor <- rep(c("a","b"), each = 100)
obj[["scran"]] <- CreateAssay5Object(data = log2(1+x))
run <- function(col) {
  inputs <- list(analysis = obj)
  params <- list("block-column" = col, top = 20)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/variance-scran.R", envir = environment())
  out
}
all_cells <- run("")
blocked <- run("donor")
stopifnot(all(c("G1","G2") %in% all_cells$features$gene),
  blocked$features$gene[1] == "G1", !"G2" %in% blocked$features$gene,
  identical(VariableFeatures(blocked$analysis[["scran"]]), blocked$features$gene),
  grepl("Missing", tryCatch(run("missing"), error = conditionMessage)))
