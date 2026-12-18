suppressPackageStartupMessages(library(SeuratObject))
obj <- CreateSeuratObject(matrix(1, 2, 8, dimnames = list(c("A","B"), paste0("c", 1:8))))
obj$x <- rep(c(0,1,3,4), 2)
obj$y <- 0
obj$field <- rep(c("one","two"), each = 4)
obj$cell_type <- rep(c("A","A","B","B"), 2)
run <- function(radius) {
  inputs <- list(analysis = obj)
  seed <- 10
  params <- list(coordinates = "metadata", "cell-type-column" = "cell_type",
                 "x-column" = "x", "y-column" = "y", "field-column" = "field",
                 radius = radius, steps = 4)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-cooccurrence.R", envir = environment())
  out
}
out <- run(4)
r <- out$results
stopifnot(out$summary$n_pairs == 24, all(r$ratio[r$radius == 1 & r$origin == r$neighbor] == 2),
          all(r$ratio[r$radius == 1 & r$origin != r$neighbor] == 0),
          all(r$ratio[r$radius == 4 & r$origin != r$neighbor] == 4/3))
stopifnot(grepl("No pairs", tryCatch(run(.5), error = conditionMessage)))
