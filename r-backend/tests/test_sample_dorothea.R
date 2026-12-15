suppressPackageStartupMessages(library(SeuratObject))
set.seed(42)
net <- subset(dorothea::dorothea_hs, tf == "MYC" & confidence == "A" & mor > 0)
genes <- c(net$target[1:100], paste0("BG", 1:500))
x <- matrix(rpois(length(genes)*120, 4), length(genes), dimnames = list(genes, paste0("c", 1:120)))
x[1:100, 61:120] <- x[1:100, 61:120] + 30
obj <- CreateSeuratObject(x)
obj$sample_id <- rep(letters[1:6], each = 20)
run <- function(minimum) {
  inputs <- list(analysis = obj)
  params <- list("sample-column" = "sample_id", "min-cells" = 10, species = "Human",
                 confidence = "A", "min-genes" = minimum)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/sample-dorothea.R", envir = environment())
  out
}
out <- run(10)
s <- subset(out$scores, regulator == "MYC")
stopifnot(nrow(s) == 6, all(s$activity[s$sample_id %in% letters[4:6]] > 0),
          all(s$activity[s$sample_id %in% letters[1:3]] < 0))
stopifnot(grepl("Too few", tryCatch(run(200), error = conditionMessage)))
