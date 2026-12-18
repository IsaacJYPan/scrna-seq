suppressPackageStartupMessages(library(SeuratObject))
set.seed(100)
obj <- CreateSeuratObject(matrix(1, 2, 80, dimnames = list(c("A","B"), paste0("c", 1:80))))
obj$x <- rep(c(runif(20), 10 + runif(20)), 2)
obj$y <- rep(runif(40), 2)
obj$field <- rep(c("one","two"), each = 40)
obj$cell_type <- rep(c("A","B","B","A"), each = 20)
run <- function(object, coords = "metadata") {
  inputs <- list(analysis = object)
  seed <- 10
  params <- list(coordinates = coords, image = "", "cell-type-column" = "cell_type",
                 "x-column" = "x", "y-column" = "y", "field-column" = "field",
                 neighbors = 4, permutations = 100)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-enrichment.R", envir = environment())
  out
}
out <- run(obj)
r <- out$results
stopifnot(sum(r$edges) == 320, all(r$edges[r$origin != r$neighbor] == 0),
  all(r$z[r$origin == r$neighbor] > 0), identical(r, run(obj)$results))
bad <- obj
bad$field <- "one"
stopifnot(grepl("Duplicate", tryCatch(run(bad), error = conditionMessage)))
first <- obj[, 1:40]
first[["fov"]] <- CreateFOV(first[[]][c("x","y")], type = "centroids", assay = "RNA")
stopifnot(identical(run(first, "image")$results, run(first)$results))
