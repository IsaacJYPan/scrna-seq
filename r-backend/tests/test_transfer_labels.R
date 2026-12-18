suppressPackageStartupMessages(library(Seurat))
set.seed(53)
x <- matrix(rpois(500*400, 2), 500, dimnames = list(paste0("G",1:500), paste0("cell",1:400)))
a <- seq_len(ncol(x)) %% 2 == 0
x[1:70,a] <- x[1:70,a] + 8
x[71:140,!a] <- x[71:140,!a] + 8
obj <- CreateSeuratObject(x)
obj$role <- rep(c("reference","query","query","reference"), 100)
truth <- ifelse(a, "Type A", "Type B")
obj$label <- ifelse(obj$role == "reference", truth, NA)
run <- function(object) {
  inputs <- list(analysis = object)
  seed <- 1
  params <- list("role-column" = "role", "label-column" = "label", dims = 10, "min-score" = .5)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/transfer-labels.R", envir = environment())
  out
}
out <- run(obj)
q <- obj$role == "query"
stopifnot(mean(out$analysis$transfer_label[q] == truth[q], na.rm = TRUE) > .95,
          out$summary$n_accepted > 180, all(is.na(out$analysis$transfer_score[!q])),
          identical(obj$label, out$analysis$label))
obj$label[1] <- NA
stopifnot(grepl("complete reference", tryCatch(run(obj), error = conditionMessage)))
