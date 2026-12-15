# vegan man/diversity.Rd, alpha diversity and specnumber.
if (!requireNamespace("vegan", quietly = TRUE)) stop("vegan is required.")
meta <- inputs$analysis[[]]
cols <- c(params[["sample-column"]], params[["cluster-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Select distinct sample and label columns.")
samples <- as.character(meta[[cols[1]]])
labels <- as.character(meta[[cols[2]]])
if (!length(labels) || anyNA(c(samples, labels)) || any(!nzchar(trimws(c(samples, labels))))) {
  stop("Sample and population labels must be complete.")
}
if (length(unique(samples)) * length(unique(labels)) > 1e6) stop("Too many sample-label combinations.")
counts <- table(sample_id = samples, population = labels)
totals <- rowSums(counts)
if (any(totals < params[["min-cells"]])) stop("Insufficient observations in a sample.")
richness <- vegan::specnumber(counts)
entropy <- vegan::diversity(counts, index = "shannon")
results <- data.frame(sample_id = rownames(counts), observations = totals, richness = richness,
  shannon = entropy, effective_types = exp(entropy), simpson = vegan::diversity(counts, index = "simpson"),
  inverse_simpson = vegan::diversity(counts, index = "invsimpson"),
  evenness = ifelse(richness > 1, entropy / log(richness), NA_real_), row.names = NULL)
proportions <- as.data.frame(counts, stringsAsFactors = FALSE, responseName = "count")
proportions$proportion <- proportions$count / totals[proportions$sample_id]
write_output("results", results)
write_output("proportions", proportions)
write_output("summary", list(n_samples = nrow(counts), n_types = ncol(counts), min_cells = min(totals)))
