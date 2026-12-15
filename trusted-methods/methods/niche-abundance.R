# speckle vignette: direct limma fit on transformed proportions. First
# estimate each donor's mean field composition in each condition.
if (!requireNamespace("limma", quietly = TRUE)) stop("limma is required.")
meta <- inputs$analysis[[]]
cols <- c(params[["niche-column"]], params[["field-column"]], params[["donor-column"]], params[["condition-column"]])
if (!all(cols %in% names(meta)) || anyDuplicated(cols)) stop("Select four distinct metadata columns.")
data <- meta[cols]
names(data) <- c("niche", "field", "donor", "condition")
data[] <- lapply(data, as.character)
if (any(vapply(data, function(x) anyNA(x) || any(!nzchar(trimws(x))), logical(1)))) stop("Missing field annotations.")
arms <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(arms) || !setequal(data$condition, arms)) stop("Expected exactly two specified conditions.")
fields <- unique(data[c("field", "donor", "condition")])
if (anyDuplicated(fields$field)) stop("Field IDs must be globally unique to one donor and condition.")
counts <- table(data$field, data$niche)
if (ncol(counts) < 2 || any(rowSums(counts) < params[["min-cells"]])) stop("Insufficient niche or field coverage.")
fields <- fields[match(rownames(counts), fields$field), ]
fields$cells <- as.numeric(rowSums(counts))
fractions <- counts / rowSums(counts)
# Group by integer codes so arbitrary donor names cannot collide.
id <- as.integer(interaction(factor(fields$donor), factor(fields$condition), drop = TRUE))
sums <- rowsum(as.matrix(fractions), id, reorder = TRUE)
info <- fields[match(seq_len(nrow(sums)), id), c("donor", "condition")]
info$n_fields <- tabulate(id)
means <- sums / info$n_fields
group <- factor(info$condition, levels = arms)
if (min(table(group)) < 3) stop("Each condition needs three donors.")
if (params[["design"]] == "paired") {
  if (any(table(info$donor, group) != 1)) stop("Both conditions required for each donor.")
  design <- model.matrix(~ group + factor(info$donor))
} else {
  if (anyDuplicated(info$donor)) stop("Repeated donors require a paired design.")
  design <- model.matrix(~ group)
}
transformed <- asin(sqrt(means))
variable <- colSums(qr.resid(qr(design), transformed)^2) > .Machine$double.eps
if (!any(variable)) stop("No residual variation across donors.")
fit <- limma::eBayes(limma::lmFit(t(transformed[, variable, drop = FALSE]), design))
p <- rep(NA_real_, ncol(means))
p[variable] <- fit$p.value[, 2]
ref <- colMeans(means[group == arms[1], , drop = FALSE])
test <- colMeans(means[group == arms[2], , drop = FALSE])
results <- data.frame(niche = colnames(counts), reference = ref, test = test,
  change_pp = 100 * (test - ref), p_value = p, FDR = p.adjust(p, "BH", n = length(p)), row.names = NULL)
donors <- info[rep(seq_len(nrow(info)), ncol(means)), , drop = FALSE]
donors$niche <- rep(colnames(means), each = nrow(info))
donors$mean_fraction <- as.vector(means)
write_output("results", results[order(results$FDR), ])
write_output("donors", donors)
write_output("fields", fields)
write_output("summary", list(n_donors = length(unique(info$donor)), n_fields = nrow(fields),
  n_significant = sum(results$FDR < params[["fdr"]], na.rm = TRUE)))
