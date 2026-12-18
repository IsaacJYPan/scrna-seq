# kBET within annotated populations on an existing embedding.
analysis <- inputs$analysis
reduction <- params[["reduction"]]
if (!reduction %in% SeuratObject::Reductions(analysis)) stop("Select an existing reduction.")
m <- analysis[[]]
columns <- c(params[["batch-column"]],params[["label-column"]])
if (anyDuplicated(columns) || !all(columns %in% names(m))) stop("Choose distinct batch and cell type columns.")
batch <- as.character(m[[columns[1]]])
types <- as.character(m[[columns[2]]])
if (anyNA(c(batch,types)) || any(!nzchar(trimws(c(batch,types)))) || length(unique(batch))<2)
  stop("Use complete labels and at least two batches.")
z <- SeuratObject::Embeddings(analysis[[reduction]])
dims <- params[["dims"]]
k <- params[["neighbors"]]
if (nrow(z)>50000 || ncol(z)<dims || !setequal(rownames(z),rownames(m))) stop("Check embedding dimensions.")
z <- z[rownames(m),seq_len(dims),drop=FALSE]
if (any(!is.finite(z))) stop("Invalid coordinates.")
set.seed(seed)
reports <- lapply(split(seq_len(nrow(m)),types),function(i) {
  groups <- factor(batch[i],levels=unique(batch))
  if (length(i)<max(100,3*k) || min(table(groups))*k/length(i)<5)
    stop("Each population needs 100 cells, three neighborhoods of cells and expected counts of five per batch.")
  if (anyDuplicated(z[i,,drop=FALSE])) stop("Duplicate embedding points within population.")
  result <- kBET::kBET(z[i,,drop=FALSE],groups,k0=as.numeric(k),heuristic=FALSE,do.pca=FALSE,
                       n_repeat=as.numeric(params[["repeats"]]),adapt=FALSE,plot=FALSE)
  observed <- result$summary$kBET.observed[1]
  expected <- result$summary$kBET.expected[1]
  if (!is.finite(observed) || !is.finite(expected)) stop("Nonfinite rejection rate.")
  data.frame(population=types[i[1]],cells=length(i),batches=nlevels(groups),
             rejection=observed,shuffled=expected)
})
summary_table <- do.call(rbind,reports)
write_output("groups",summary_table)
write_output("summary",list(n_groups=nrow(summary_table),mean_rejection=mean(summary_table$rejection),
                            mean_shuffled=mean(summary_table$shuffled)))
