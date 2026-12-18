suppressPackageStartupMessages(library(SeuratObject))
set.seed(22)
seed <- 1
genes <- c("CXCL12", "CCL5", "CXCL8", "CXCR4", "CCR5", "CXCR1", "CXCR2", "CCR1", "CCR3", "ACKR3")
counts <- matrix(0, 11, 160, dimnames = list(c(genes, "Other"), paste0("c", 1:160)))
sender <- rep(c(TRUE, FALSE), each = 40, times = 2)
counts[1:3, sender] <- rpois(240, 30)
counts[4:10, !sender] <- rpois(560, 20)
counts[11, ] <- 100
counts[1, 81:120] <- 0
obj <- CreateSeuratObject(counts)
obj$condition <- rep(c("control", "treated"), each = 80)
obj$cell_type <- ifelse(sender, "A", "B")
run <- function(a, b, min_cells = 10) {
  inputs <- list(analysis = obj)
  params <- list("cell-type-column"="cell_type", "condition-column"="condition", reference=a,
                 test=b, "min-cells"=min_cells, species="human")
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/compare-cellchat.R", envir = environment())
  out$results
}
result <- run("control", "treated")
edge <- subset(result, sender == "A" & receiver == "B")
stopifnot(nrow(result) == 4, edge$count_change < 0, edge$reference_weight > 0)
reverse <- run("treated", "control")
stopifnot(isTRUE(all.equal(reverse$weight_change, -result$weight_change)),
          identical(reverse$count_change, -result$count_change))
stopifnot(grepl("enough cells", tryCatch(run("control", "treated", 41), error = conditionMessage)))
