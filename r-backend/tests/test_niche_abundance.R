suppressPackageStartupMessages(library(SeuratObject))
meta <- do.call(rbind, lapply(1:8, function(i) {
  p <- c(0,1,2,3,7,8,9,10)[i]
  data.frame(donor = i, condition = if (i <= 4) "control" else "treated",
    field = paste0(i, rep(c("a", "b"), c(10,100))),
    niches = c(rep(c("A","B"), c(p,10-p)), rep(c("A","B"), each = 50)))
}))
rownames(meta) <- paste0("c", seq_len(nrow(meta)))
obj <- CreateSeuratObject(matrix(1, 2, nrow(meta), dimnames = list(c("X","Y"), rownames(meta))), meta.data = meta)
run <- function(object, design = "independent") {
  inputs <- list(analysis = object)
  params <- list("niche-column" = "niches", "field-column" = "field", "donor-column" = "donor",
    "condition-column" = "condition", reference = "control", test = "treated", design = design,
    "min-cells" = 10, fdr = .05)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/niche-abundance.R", envir = environment())
  out
}
out <- run(obj)
stopifnot(out$summary$n_donors == 8, out$summary$n_fields == 16,
  abs(out$results$change_pp[out$results$niche == "A"] - 35) < 1e-8,
  all(out$results$FDR < .01), out$donors$mean_fraction[1] == .25)
obj$donor <- (obj$donor - 1) %% 4 + 1
stopifnot(run(obj, "paired")$summary$n_donors == 4,
          grepl("Repeated", tryCatch(run(obj), error = conditionMessage)))
obj$field <- "same"
stopifnot(grepl("globally", tryCatch(run(obj), error = conditionMessage)))
