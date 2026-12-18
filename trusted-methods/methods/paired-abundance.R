# Phipson et al. Bioinformatics 2022, doi:10.1093/bioinformatics/btac582.
# speckle vignette: paired design and direct limma modelling of transformed
# proportions. See catalog for pinned code and differences from propeller.
if (!requireNamespace("limma", quietly = TRUE)) stop("This method requires limma.")
meta <- inputs$analysis[[]]
columns <- c(params[["cluster-column"]], params[["sample-column"]],
             params[["condition-column"]], params[["donor-column"]])
if (anyDuplicated(columns) || !all(columns %in% names(meta))) {
  stop("Select four distinct metadata columns for cluster, sample, condition and donor.")
}
values <- lapply(meta[columns], as.character)
if (any(vapply(values, function(x) anyNA(x) || any(!nzchar(trimws(x))), logical(1)))) {
  stop("Cluster, sample, condition and donor labels must be complete.")
}
names(values) <- c("cluster", "sample", "condition", "donor")
cells <- as.data.frame(values, stringsAsFactors = FALSE)
conditions <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(conditions) || !setequal(unique(cells$condition), conditions)) {
  stop("Supply exactly two distinct conditions matching the reference and test labels.")
}
info <- unique(cells[c("sample", "condition", "donor")])
if (anyDuplicated(info$sample)) stop("Each sample ID must identify one donor and condition.")
if (any(table(info$donor, info$condition) != 1L)) {
  stop("Each donor must have exactly one sample per condition. Check missing pairs or technical replicates.")
}
n_pairs <- length(unique(info$donor))
if (n_pairs < params[["min-pairs"]]) stop("Too few complete donor pairs.")
if (length(unique(cells$cluster)) < 2L) stop("At least two cell types are required.")

# speckle R/getTransformedProps.R, asin branch. Keep zero-count combinations.
counts <- table(sample = cells$sample, cluster = cells$cluster)
info <- info[match(rownames(counts), info$sample), ]
props <- counts / rowSums(counts)
transformed <- t(asin(sqrt(props)))
donor <- factor(info$donor)
group <- factor(info$condition, levels = conditions)
ref <- which(group == conditions[1])
test <- which(group == conditions[2])
test <- test[match(donor[ref], donor[test])]
delta <- transformed[, test] - transformed[, ref]
variable <- apply(delta, 1, sd) > sqrt(.Machine$double.eps)
if (!any(variable)) stop("No cell type has variable paired differences.")

# As in the vignette, put group first and block by pair. With two groups
# an intercept and the second coefficient give test minus reference.
design <- model.matrix(~ group + donor)
fit <- limma::lmFit(transformed[variable, , drop = FALSE], design)
fit <- limma::eBayes(fit, robust = FALSE)
p <- rep(NA_real_, ncol(counts))
p[variable] <- fit$p.value[, 2]
if (any(!is.finite(p[variable]))) stop("Non-finite p-values from limma.")
results <- data.frame(
  cluster = colnames(counts), reference_mean = colMeans(props[ref, ]),
  test_mean = colMeans(props[test, ]),
  change_pp = 100 * colMeans(props[test, ] - props[ref, ]),
  asin_difference = rowMeans(delta), p_value = p,
  FDR = p.adjust(p, method = "BH", n = length(p)),
  status = ifelse(variable, "tested", "constant paired differences"), row.names = NULL
)
samples <- as.data.frame(counts, stringsAsFactors = FALSE, responseName = "count")
index <- match(samples$sample, info$sample)
samples$donor <- info$donor[index]
samples$condition <- info$condition[index]
samples$total <- as.vector(rowSums(counts))[index]
samples$proportion <- samples$count / samples$total
write_output("summary", list(n_pairs = n_pairs, n_tested = sum(variable),
  n_significant = sum(results$FDR < params[["fdr"]], na.rm = TRUE),
  reference = conditions[1], test = conditions[2]))
write_output("results", results[order(results$FDR), ])
write_output("proportions", samples)
