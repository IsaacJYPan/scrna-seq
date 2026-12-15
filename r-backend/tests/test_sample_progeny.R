suppressPackageStartupMessages(library(SeuratObject))
set.seed(101)
model <- progeny::getModel("Human", top = 100)
genes <- rownames(model)
x <- matrix(rpois(length(genes)*120, 4), length(genes), dimnames = list(genes, paste0("c", 1:120)))
positive <- model$EGFR > 0
x[positive, 61:120] <- x[positive, 61:120] + 30
obj <- CreateSeuratObject(x)
obj$sample_id <- rep(letters[1:6], each = 20)
run <- function(minimum) {
  inputs <- list(analysis = obj)
  params <- list("sample-column" = "sample_id", "min-cells" = 10, species = "Human",
                 top = 100, "min-genes" = minimum)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/sample-progeny.R", envir = environment())
  out
}
out <- run(10)
s <- subset(out$scores, pathway == "EGFR")
stopifnot(nrow(s) == 6, all(s$activity_z[4:6] > s$activity_z[1:3]),
          abs(mean(s$activity_z)) < 1e-8, abs(sd(s$activity_z)-1) < 1e-8)
stopifnot(grepl("Insufficient", tryCatch(run(500), error = conditionMessage)))
