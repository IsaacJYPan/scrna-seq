suppressPackageStartupMessages(library(SeuratObject))
set.seed(44)
depth <- rep(c(1,3), 150)
x <- matrix(rpois(300*500, rep(depth, each = 500)), 500,
            dimnames = list(paste0("G",1:500), paste0("C",1:300)))
x[1:100,1:150] <- x[1:100,1:150]*3
obj <- CreateSeuratObject(x)
obj$pool <- rep(c("A","B"), each = 150)
run <- function(column, object = obj) {
  inputs <- list(analysis = object)
  seed <- 3
  params <- list("cluster-column" = column, "min-mean" = .1)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/normalize-scran.R", envir = environment())
  out$analysis
}
for (col in c("pool", "")) {
  a <- run(col)
  f <- a$scran_factor
  z <- LayerData(a[["scran"]], layer = "data")
  stopifnot(cor(depth, f) > .9, max(abs(z[1, ] - log2(1+x[1, ]/f))) < 1e-7,
            identical(DefaultAssay(a), "RNA"), identical(LayerData(a, layer = "counts"), LayerData(obj, layer = "counts")))
}
stopifnot(grepl("Existing", tryCatch(run("pool", a), error = conditionMessage)))
stopifnot(grepl("Missing", tryCatch(run("absent"), error = conditionMessage)))
