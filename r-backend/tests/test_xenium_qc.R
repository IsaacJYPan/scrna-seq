suppressPackageStartupMessages(library(SeuratObject))
x <- matrix(c(0,0,2,3,4,0,2,1), 2, dimnames = list(c("A","B"), paste0("c", 1:4)))
obj <- CreateSeuratObject(x, assay = "Xenium")
obj$field <- c("s1","s1","s2","s2")
obj$area <- c(10,10,0,10)
obj$nucleus <- c(0,3,0,11)
run <- function(area = "area", nucleus = "nucleus", object = obj) {
  inputs <- list(analysis = object)
  params <- list("field-column" = "field", "area-column" = area, "nucleus-column" = nucleus,
                 "min-counts" = 1, "min-genes" = 1)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/xenium-qc.R", envir = environment())
  out
}
out <- run()
stopifnot(out$summary$n_review == 3, out$summary$n_empty == 1, nrow(out$fields) == 2,
  out$analysis$xqc_transcript_density[2] == .5, out$analysis$xqc_nuclear_fraction[2] == .3,
  is.na(out$analysis$xqc_nuclear_fraction[4]), run("", "")$summary$n_review == 1,
  grepl("both", tryCatch(run("", "nucleus"), error = conditionMessage)),
  grepl("overwritten", tryCatch(run(object = out$analysis), error = conditionMessage)))
