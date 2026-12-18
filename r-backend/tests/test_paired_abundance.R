# Run from repository root with Rscript r-backend/tests/test_paired_abundance.R
# Mimic the Seurat metadata accessor without loading an expression matrix.
`[[.metadata_fixture` <- function(x, ...) unclass(x)$metadata
run_method <- function(metadata, reverse = FALSE) {
  inputs <- list(analysis = structure(list(metadata = metadata), class = "metadata_fixture"))
  params <- list("cluster-column" = "cell_type", "sample-column" = "sample_id",
                 "condition-column" = "condition", "donor-column" = "donor",
                 "min-pairs" = 3, fdr = 0.05, reference = "control", test = "treated")
  if (reverse) params[c("reference", "test")] <- params[c("test", "reference")]
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/paired-abundance.R", envir = environment())
  out
}
# Deliberately order samples differently in each arm.
fixture <- do.call(rbind, lapply(1:8, function(i) {
  a <- c(0, 10, 15, 30, 22, 24, 30, 40)[i]
  b <- c(30, 30, 20, 20, 24, 26, 20, 19)[i]
  data.frame(sample_id = letters[c(4:1, 5:8)[i]], donor = rep(1:4, 2)[i],
             condition = if (i <= 4) "control" else "treated",
             cell_type = rep(LETTERS[1:4], c(a, b, 90-a-b, 10)))
}))
out <- run_method(fixture)
r <- out$results
rev_r <- run_method(fixture[nrow(fixture):1, ], TRUE)$results
rev_r <- rev_r[match(r$cluster, rev_r$cluster), ]
stopifnot(out$summary$n_pairs == 4, out$summary$n_tested == 3,
          nrow(out$proportions) == 32, sum(out$proportions$count == 0) == 1,
          abs(r$change_pp[r$cluster == "A"] - 15.25) < 1e-10,
          is.na(r$FDR[r$cluster == "D"]),
          isTRUE(all.equal(r$FDR, p.adjust(r$p_value, "BH", n = 4))),
          isTRUE(all.equal(r$p_value, rev_r$p_value)),
          isTRUE(all.equal(r$change_pp, -rev_r$change_pp)))
# Independent equivalent fit on within-donor differences.
mat <- asin(sqrt(t(table(fixture$sample_id, fixture$cell_type)) / 100))
diffs <- mat[1:3, 5:8] - mat[1:3, 4:1]
fit <- limma::eBayes(limma::lmFit(diffs, matrix(1, 4, 1)))
stopifnot(isTRUE(all.equal(unname(fit$p.value[, 1]), r$p_value[match(LETTERS[1:3], r$cluster)])))
reject <- function(data, reason) {
  message <- tryCatch({run_method(data); ""}, error = conditionMessage)
  stopifnot(grepl(reason, message, fixed = TRUE))
}
reject(subset(fixture, donor <= 2), "Too few")
reject(subset(fixture, sample_id != "a"), "exactly one")
reject(rbind(fixture, transform(fixture[1, ], sample_id = "extra")), "exactly one")
reject(transform(fixture, sample_id = donor), "sample ID")
reject(transform(fixture, donor = NA), "complete")
reject(transform(fixture, condition = "control"), "two distinct")
reject(transform(fixture, cell_type = "A"), "two cell types")
