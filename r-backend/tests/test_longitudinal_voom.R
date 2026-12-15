suppressPackageStartupMessages(library(SeuratObject))
set.seed(41)
visits <- expand.grid(donor = letters[1:6], time = 0:3)[-c(4, 9), ]
means <- matrix(rgamma(600, 20, 2), 100)[, match(visits$donor, letters)]
means[1, ] <- 2 * 2^visits$time
means[2, ] <- 64 / 2^visits$time
ids <- rep(seq_len(nrow(visits)), each = 20)
x <- matrix(rpois(100*length(ids), means[, ids]), 100,
            dimnames = list(paste0("G", 1:100), paste0("c", seq_along(ids))))
obj <- CreateSeuratObject(x)
obj$sample_id <- ids
obj$donor <- as.character(visits$donor[ids])
obj$time <- visits$time[ids]
obj$batch <- rep(c("A","B"), length.out = nrow(visits))[ids]
run <- function(object) {
  inputs <- list(analysis = object)
  params <- list("sample-column" = "sample_id", "donor-column" = "donor", "time-column" = "time",
                 "batch-column" = "batch", "min-cells" = 10, fdr = .05)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/longitudinal-voom.R", envir = environment())
  out
}
out <- run(obj)
r <- out$results
stopifnot(out$summary$n_samples == 22, out$summary$n_donors == 6,
          all(r$adj.P.Val[match(c("G1", "G2"), r$gene)] < .01),
          abs(r$logFC[r$gene == "G1"] - 1) < .25, abs(r$logFC[r$gene == "G2"] + 1) < .25)
bad <- obj
bad$time <- 0
stopifnot(grepl("one biological", tryCatch(run(bad), error = conditionMessage)))
bad$time <- "non-numeric"
stopifnot(grepl("numeric", tryCatch(run(bad), error = conditionMessage)))
stopifnot(grepl("too few cells", tryCatch(run(obj[, -(1:15)]), error = conditionMessage)))
