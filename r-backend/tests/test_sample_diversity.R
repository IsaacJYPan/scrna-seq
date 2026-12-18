suppressPackageStartupMessages(library(SeuratObject))
obj <- CreateSeuratObject(matrix(1, 2, 40, dimnames = list(c("A","B"), paste0("c", 1:40))))
obj$sample_id <- rep(c("mixed","pure"), each = 20)
obj$cell_type <- rep(c("A","B","A"), c(10,10,20))
run <- function(object) {
  inputs <- list(analysis = object)
  params <- list("sample-column" = "sample_id", "cluster-column" = "cell_type", "min-cells" = 10)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/sample-diversity.R", envir = environment())
  out
}
r <- run(obj)$results
stopifnot(all.equal(r$shannon, c(log(2),0)), all(r$inverse_simpson == c(2,1)),
          all(r$simpson == c(.5,0)), r$evenness[1] == 1, is.na(r$evenness[2]))
stopifnot(run(obj[, 21:40])$results$richness == 1)
obj$cell_type[1] <- NA
stopifnot(grepl("complete", tryCatch(run(obj), error = conditionMessage)))
