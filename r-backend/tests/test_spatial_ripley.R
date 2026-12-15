suppressPackageStartupMessages(library(SeuratObject))
obj <- CreateSeuratObject(matrix(1, 2, 4, dimnames = list(c("A","B"), paste0("c", 1:4))))
obj$x <- c(1,2,5,6)
obj$y <- c(2,2,6,7)
obj$field <- "one"
obj$cell_type <- c("A","A","A","B")
run <- function(object, xmax = 10) {
  inputs <- list(analysis = object)
  params <- list(coordinates = "metadata", "cell-type-column" = "cell_type",
                 "x-column" = "x", "y-column" = "y", "field-column" = "field",
                 xmin = 0, xmax = xmax, ymin = 0, ymax = 10, radius = 2, steps = 4, "min-cells" = 3)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-ripley.R", envir = environment())
  out
}
out <- run(obj)
# Two ordered pairs at distance one with a 90% window overlap.
stopifnot(out$summary$n_types == 1, out$curves$K[2] == 0,
          abs(out$curves$K[3] - 100 * 2 / (6 * .9)) < 1e-8,
          grepl("outside", tryCatch(run(obj, 4), error = conditionMessage)))
obj$field[2] <- "two"
stopifnot(grepl("one rectangular", tryCatch(run(obj), error = conditionMessage)))
