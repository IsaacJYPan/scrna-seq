# Prespecified ligand-receptor product vs receiver target expression across donors.
analysis <- inputs$analysis
meta <- analysis[[]]
cols <- c(params[["sample-column"]],params[["donor-column"]],params[["condition-column"]],params[["cell-type-column"]])
if (!all(cols %in% names(meta)) || anyDuplicated(cols)) stop("Supply distinct sample, donor, condition and type columns.")
m <- meta[cols]
names(m) <- c("sample_id","donor","condition","population")
m[] <- lapply(m,as.character)
if (anyNA(m) || any(!nzchar(trimws(unlist(m))))) stop("Incomplete design labels.")
info <- unique(m[1:3])
if (anyDuplicated(info$sample_id)) stop("Conflicting sample metadata.")
if (length(unique(info$condition))!=1 || nrow(info)<8 || anyDuplicated(info$donor))
  stop("Use one condition with at least eight independent donors, one specimen each.")
ligand <- params[["ligand"]]
receptor <- params[["receptor"]]
targets <- trimws(strsplit(params[["genes"]],",",fixed=TRUE)[[1]])
genes <- c(ligand,receptor,targets)
if (!length(targets) || length(targets)>100 || anyDuplicated(genes))
  stop("Provide distinct partners and one to 100 distinct receiver targets.")
sender <- params[["sender"]]
receiver <- params[["receiver"]]
if (sender==receiver) stop("Use distinct sender and receiver populations.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth==0)) stop("Empty RNA library.")
if (nrow(counts)*nrow(info)>1e7) stop("Reduce the sample matrix.")
estimate <- function(pop) {
  selected <- which(m$population==pop)
  index <- match(m$sample_id[selected],info$sample_id)
  n <- tabulate(index,nrow(info))
  if (any(n<params[["min-cells"]])) stop("Insufficient cells of each partner per sample.")
  map <- Matrix::sparseMatrix(i=selected,j=index,x=1,dims=c(ncol(counts),nrow(info)))
  bulk <- as.matrix(counts %*% map)
  colnames(bulk) <- info$sample_id
  y <- edgeR::DGEList(bulk)
  if (!all(genes %in% rownames(bulk))) stop("All genes must be measured.")
  if (any(colSums(bulk)<=0)) stop("Empty donor library.")
  log2(1+edgeR::cpm(edgeR::calcNormFactors(y),log=FALSE)[genes,,drop=FALSE])
}
s <- estimate(sender)
r <- estimate(receiver)
product <- s[ligand,]*r[receptor,]
if (sum(product>0)<5 || stats::sd(product)<1e-10) stop("Insufficient joint detection or variation.")
set.seed(seed)
B <- params[["permutations"]]
if (B*length(targets)*length(product)>2e8) stop("Reduce target count or permutations.")
u <- as.numeric(scale(rank(product)))
results <- do.call(rbind,lapply(targets,function(g) {
  y <- r[g,]
  if (sum(y>0)<5 || stats::sd(y)<1e-10) stop("Insufficient target detection or variation.")
  pearson <- stats::cor.test(product,y,method="pearson")
  v <- as.numeric(scale(rank(y)))
  rho <- sum(u*v)/(length(u)-1)
  null <- replicate(B,sum(sample(u)*v)/(length(u)-1))
  p_rank <- (1+sum(abs(null)>=abs(rho)-1e-12))/(1+B)
  data.frame(ligand=ligand,receptor=receptor,target=g,
             pearson=unname(pearson$estimate),pearson_p=pearson$p.value,
             spearman=rho,spearman_p=p_rank)
}))
adjusted <- matrix(stats::p.adjust(c(results$pearson_p,results$spearman_p),"BH"),ncol=2)
results$pearson_fdr <- adjusted[,1]
results$spearman_fdr <- adjusted[,2]
write_output("results",results)
write_output("samples",data.frame(info,ligand_log_cpm=s[ligand,],receptor_log_cpm=r[receptor,],product=product))
write_output("summary",list(n_samples=nrow(info),n_targets=length(targets),n_significant=sum(adjusted<.05)))
