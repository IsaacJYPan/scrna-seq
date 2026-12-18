suppressPackageStartupMessages(library(SeuratObject))
set.seed(109)
n <- 480
group <- rep(c("control", "treated"), each = n/2)
state <- runif(n) < ifelse(group == "control", .12, .85)
time <- seq(0, 1, length.out = n)
x <- matrix(rpois(100*n, 3), 100, dimnames = list(paste0("G", 1:100), paste0("c", 1:n)))
x[1:3, state] <- 50
x[4, ] <- rpois(n, 1+50*time)
obj <- CreateSeuratObject(x)
obj$sample_id <- rep(paste0("s", 1:8), each = 60)
obj$condition <- group
obj$slingPseudotime_1 <- time
obj$slingWeight_1 <- 1
pc <- matrix(rnorm(n*10), n, dimnames = list(colnames(x), paste0("PC_", 1:10)))
pc[,1] <- pc[,1] + 8*state
obj[["pca"]] <- CreateDimReducObject(pc, key = "PC_", assay = "RNA")
run <- function(key, params, object = obj) {
  inputs <- list(analysis = object)
  seed <- 1
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source(paste0("trusted-methods/methods/", key, ".R"), envir = environment())
  out
}

reject <- function(expr, reason) {
  problem <- tryCatch({force(expr); ""}, error = conditionMessage)
  if (!grepl(reason, problem, fixed = TRUE)) stop("Expected ", reason, ", got ", problem)
}
ucell <- list(assay = "RNA", "gene-sets" = "Marker:G1,G2,G3,X", "min-genes" = 3, "max-rank" = 50)
u <- run("score-ucell", ucell)
score <- u$analysis$Marker_UCell
stopifnot(u$coverage$found == 3, u$coverage$missing == "X", all(score >= 0 & score <= 1),
          mean(score[state]) > mean(score[!state]), all(score[state & x[4, ] < 50] == 1))
reject(run("score-ucell", ucell, u$analysis), "unique signature")
reject(run("score-ucell", modifyList(ucell, list("min-genes" = 4))), "Too few")

milo <- list("sample-column" = "sample_id", "condition-column" = "condition",
             reference = "control", test = "treated", reduction = "pca", dims = 10,
             neighbors = 25, fraction = .2, fdr = .05)
m <- run("abundance-milo", milo)
enriched <- state[match(m$results$index_cell, colnames(obj))]
stopifnot(m$summary$n_samples == 8, sum(m$samples$cells) == n, !anyNA(enriched),
          median(m$results$logFC[enriched]) > 0, median(m$results$logFC[!enriched]) < 0,
          m$summary$n_significant > 0)
bad <- obj
bad$sample_id <- rep(1:4, length.out = n)
reject(run("abundance-milo", milo, bad), "one condition")
bad$sample_id <- group
reject(run("abundance-milo", milo, bad), "independent samples")

trade <- list(lineage = 1, "min-weight" = .5, knots = 5, "max-genes" = 90, "min-cells" = 10, fdr = .05)
tr <- run("trajectory-tradeseq", trade)
genes <- tr$results
stopifnot(nrow(genes) == 90, "G4" %in% genes$gene, genes$FDR[genes$gene == "G4"] < .01,
          tr$summary$n_significant < nrow(genes) / 2,
          isTRUE(all.equal(genes$FDR, p.adjust(genes$pvalue, "BH", n = nrow(genes)))))
reject(run("trajectory-tradeseq", modifyList(trade, list(lineage = 2))), "existing lineage")
bad <- obj
bad$slingWeight_1 <- 0
reject(run("trajectory-tradeseq", trade, bad), "Too few cells")
