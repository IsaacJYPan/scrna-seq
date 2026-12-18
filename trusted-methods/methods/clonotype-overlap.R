# scRepertoire clonalOverlap, unique sets and frequency-weighted similarity.
meta <- inputs$analysis[[]]
cols <- c(params[["sample-column"]], params[["clone-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Select distinct sample and clonotype columns.")
samples <- as.character(meta[[cols[1]]])
clones <- trimws(as.character(meta[[cols[2]]]))
if (anyNA(samples) || any(!nzchar(trimws(samples)))) stop("Sample IDs are required.")
ids <- sort(unique(samples))
if (length(ids) < 2 || length(ids) > 500) stop("Select 2 to 500 sample groups.")
assigned <- !is.na(clones) & nzchar(clones) & !tolower(clones) %in% c("na","none","unassigned","unknown")
group <- match(samples,ids)
total <- tabulate(group,length(ids))
used <- tabulate(group[assigned],length(ids))
if (any(used < params[["min-cells"]])) stop("Too few assigned cells in at least one group.")
counts <- Matrix::sparseMatrix(i = match(clones[assigned], unique(clones[assigned])),
                               j = group[assigned], x = 1, dims = c(length(unique(clones[assigned])), length(ids)))
present <- counts > 0
richness <- Matrix::colSums(present)
common <- as.matrix(Matrix::crossprod(present * 1))
freq <- counts %*% Matrix::Diagonal(x = 1 / used)
products <- as.matrix(Matrix::crossprod(freq))
pairs <- which(upper.tri(products), arr.ind = TRUE)
i <- pairs[,1]
j <- pairs[,2]
shared <- common[pairs]
similarity <- 2 * products[pairs] / (diag(products)[i] + diag(products)[j])
write_output("results", data.frame(first = ids[i], second = ids[j], shared = shared,
  jaccard = shared / (richness[i] + richness[j] - shared), morisita_horn = similarity))
write_output("groups", data.frame(sample = ids, cells = total, assigned = used,
                                  excluded = total - used, clonotypes = richness))
write_output("summary", list(n_groups = length(ids), n_assigned = sum(used), n_excluded = sum(!assigned)))
