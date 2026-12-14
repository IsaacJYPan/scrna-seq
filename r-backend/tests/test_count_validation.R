suppressMessages(library(Matrix))
source("r-backend/lib/conditionComparison.R")

for (value in c(4, -1, 0.5, Inf, NA_real_)) {
  dense <- matrix(c(1, 0, 2, 3, 0, value), nrow = 2)
  sparse <- Matrix(dense, sparse = TRUE)
  for (counts in list(dense, sparse, as(sparse, "RsparseMatrix"), as(sparse, "TsparseMatrix"))) {
    error <- tryCatch(validate_condition_counts(counts, "RNA", block_size = 2L), error = identity)
    if (isTRUE(value == 4)) {
      stopifnot(is.null(error))
    } else {
      stopifnot(inherits(error, "error"), grepl("non-negative integer counts", conditionMessage(error)))
    }
  }
}
validate_condition_counts(sparseMatrix(i = integer(), j = integer(), x = numeric(), dims = c(30000, 100000)), "RNA")
