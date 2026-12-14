#!/usr/bin/env Rscript
# Moran's I must not reward a gene for differing between tissue sections:
# each gene is centred within its own section. Spatial accessors are stubbed,
# so this needs Matrix and RANN but no Seurat object.
suppressMessages({ library(Matrix); library(RANN) })

runtime <- new.env(parent = globalenv())
wanted <- c("spatial_moran_genes", "spatial_neighbour_pairs", "spatial_moran_by_section",
            "spatial_neighbourhood_enrichment", "mask_unshared_pairs")
for (expression in parse(file.path("r-backend", "plumber.R"))) {
  if (is.call(expression) && identical(expression[[1L]], as.name("<-")) && is.symbol(expression[[2L]]) &&
      as.character(expression[[2L]]) %in% wanted) eval(expression, runtime)
}
stopifnot(all(wanted %in% ls(runtime)))

# Two 20 x 20 grids of spots.
grid <- expand.grid(x = seq_len(20), y = seq_len(20))
cells_a <- paste0("a", seq_len(nrow(grid)))
cells_b <- paste0("b", seq_len(nrow(grid)))
cells <- c(cells_a, cells_b)
set.seed(1)
offset <- c(rep(0, length(cells_a)), rep(5, length(cells_b)))
noise <- rnorm(length(cells))
data <- rbind(
  # Higher in section B, no pattern inside either section.
  section_only = offset + noise,
  # A left-to-right gradient inside both sections.
  gradient = c(grid$x, grid$x) / 4 + rnorm(length(cells), sd = 0.2),
  flat = rnorm(length(cells))
)
colnames(data) <- cells
data <- Matrix(data, sparse = TRUE)

obj <- list(cells = cells)
runtime$Images <- function(obj) c("A", "B")
runtime$colnames <- function(x) if (is.list(x) && !is.null(x$cells)) x$cells else base::colnames(x)
runtime$DefaultAssay <- function(obj) "Spatial"
runtime$LayerData <- function(obj, assay, layer) data
runtime$tissue_embedding <- function(obj, image) {
  emb <- cbind(tissue_1 = as.numeric(grid$x), tissue_2 = as.numeric(grid$y))
  rownames(emb) <- if (identical(image, "A")) cells_a else cells_b
  emb
}
environment(runtime$spatial_moran_genes) <- runtime
environment(runtime$spatial_neighbour_pairs) <- runtime
environment(runtime$spatial_moran_by_section) <- runtime

scores <- runtime$spatial_moran_genes(obj, rownames(data))
pairs <- runtime$spatial_neighbour_pairs(obj)
chunked <- runtime$spatial_moran_genes(obj, rownames(data), chunk = 2L, pairs = pairs)
stopifnot(isTRUE(all.equal(scores, chunked)))
score <- setNames(scores$moran_i, scores$gene)
stopifnot(score[["gradient"]] > 0.8)
stopifnot(abs(score[["section_only"]]) < 0.15)
stopifnot(abs(score[["flat"]]) < 0.15)
stopifnot(identical(scores$gene[1], "gradient"))

per <- runtime$spatial_moran_by_section(obj, c("gradient", "section_only"))
stopifnot(identical(sort(unique(per$section)), c("A", "B")), all(per$spots == 400))
stopifnot(all(per$moran_i[per$gene == "gradient"] > 0.8))
stopifnot(all(abs(per$moran_i[per$gene == "section_only"]) < 0.15))
only_b <- runtime$spatial_moran_by_section(obj, "gradient", only = "B")
stopifnot(identical(only_b$section, "B"))
# A supplied graph must give the same enrichment under the same seed.
runtime$Images <- function(obj) "A"
labels <- rep(c("one", "two"), length.out = length(cells))
single_pairs <- runtime$spatial_neighbour_pairs(obj)
expected <- runtime$spatial_neighbourhood_enrichment(obj, labels, permutations = 10L)
runtime$spatial_neighbour_pairs <- function(...) stop("Rebuilt supplied graph")
actual <- runtime$spatial_neighbourhood_enrichment(obj, labels, permutations = 10L, pairs = single_pairs)
stopifnot(!is.null(expected), identical(expected, actual))
cat("spatial Moran section tests passed\n")
