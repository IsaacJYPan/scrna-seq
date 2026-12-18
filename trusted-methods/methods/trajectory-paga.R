# Scanpy PAGA v1.2 connectivity model on a directed nearest-neighbor graph.
analysis <- inputs$analysis
metadata <- analysis[[]]
column <- params[["cluster-column"]]
reduction <- params[["reduction"]]
dims <- params[["dims"]]
k <- params[["neighbors"]]
if (!column %in% names(metadata) || !reduction %in% SeuratObject::Reductions(analysis))
  stop("Select existing cluster labels and a saved embedding.")
groups <- factor(as.character(metadata[[column]]))
if (anyNA(groups) || any(!nzchar(trimws(levels(groups)))) || nlevels(groups)<3 ||
    nlevels(groups)>200 || min(table(groups))<3) stop("Use 3 to 200 groups of at least three cells.")
coords <- SeuratObject::Embeddings(analysis[[reduction]])
n <- nrow(metadata)
if (!setequal(rownames(coords),rownames(metadata)) || ncol(coords)<dims || n>100000 || k>=n-1)
  stop("Check dimensions, graph size and neighbor count.")
coords <- coords[rownames(metadata),seq_len(dims),drop=FALSE]
if (any(!is.finite(coords)) || anyDuplicated(coords)) stop("Use finite distinct points.")
set.seed(seed)
nn <- BiocNeighbors::findKNN(coords,k=k+1L,BNPARAM=BiocNeighbors::VptreeParam())
if (any(nn$distance[,k]==nn$distance[,k+1L])) stop("Tied distances at the neighborhood boundary. Review embedding.")
edges <- table(rep(groups,k),groups[as.vector(nn$index[,seq_len(k),drop=FALSE])])
sizes <- as.numeric(table(groups))
expected <- 2*k*outer(sizes,sizes)/(n-1)
between <- edges+t(edges)
ij <- which(upper.tri(between),arr.ind=TRUE)
score <- pmin(1,between[ij]/expected[ij])
# Kruskal on reciprocal positive scores. Retain disconnected components.
component <- seq_along(sizes)
tree <- rep(FALSE,length(score))
for (i in order(-score)) {
  if (score[i]<=0) break
  a <- component[ij[i,1]]
  b <- component[ij[i,2]]
  if (a!=b) {
    component[component==b] <- a
    tree[i] <- TRUE
  }
}
write_output("edges",data.frame(source=levels(groups)[ij[,1]],destination=levels(groups)[ij[,2]],
                                observed=between[ij],expected=expected[ij],connectivity=score,forest=tree))
write_output("groups",data.frame(population=levels(groups),cells=sizes,
                                 internal_edges=as.numeric(diag(edges)),component=component))
write_output("summary",list(n_groups=length(sizes),n_components=length(unique(component)),n_links=sum(score>0)))
