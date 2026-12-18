# inferCNV running-mean expression profile, one specimen, two groups.
analysis <- inputs$analysis
meta <- analysis[[]]
column <- params[["group-column"]]
if (!column %in% names(meta)) stop("Supply a reference and query grouping.")
group <- as.character(meta[[column]])
arms <- c(params[["reference"]],params[["query"]])
if (anyDuplicated(arms) || !setequal(group,arms) || min(table(group))<20) {
  stop("Select exactly two groups with at least 20 cells each.")
}
ref <- group==arms[1]
width <- 2*params[["half-window"]]+1
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth == 0)) stop("Empty RNA library.")
eligible <- rownames(counts)[Matrix::rowMeans(counts[,ref,drop=FALSE])>=params[["cutoff"]]]
db <- org.Hs.eg.db::org.Hs.eg.db
symbols <- intersect(eligible,AnnotationDbi::keys(db,keytype="SYMBOL"))
if (length(symbols)<5*width) stop("Too few matched human symbols.")
a <- AnnotationDbi::select(db,keys=symbols,keytype="SYMBOL",columns="CHRLOC")
if (!all(c("CHRLOCCHR","CHRLOC") %in% names(a))) stop("Install human annotation with chromosome positions.")
a <- a[a$CHRLOCCHR %in% as.character(1:22) & is.finite(a$CHRLOC),]
a <- unique(data.frame(gene=a$SYMBOL,chr=as.integer(as.character(a$CHRLOCCHR)),pos=abs(a$CHRLOC)))
# Collapse transcript starts, excluding symbols on multiple autosomes.
loci <- unique(a[c("gene","chr")])
ambiguous <- loci$gene[duplicated(loci$gene)]
a <- a[!a$gene %in% ambiguous,]
a <- a[order(a$chr,a$pos,a$gene),]
a <- a[!duplicated(a$gene),]
a <- a[as.integer(table(a$chr)[as.character(a$chr)])>=width,]
if (length(unique(a$chr))<5) stop("Need five or more autosomes spanning the smoothing window.")
if (nrow(a)*length(group)>5e7) stop("Subset cells before dense smoothing.")
x <- as.matrix(counts[a$gene,,drop=FALSE])
library_size <- colSums(x)
if (any(library_size==0)) stop("Empty mapped library.")
x <- log2(1+sweep(x,2,library_size/median(library_size),"/"))
x <- x-rowMeans(x[,ref,drop=FALSE])
x[x>3] <- 3
x[x< -3] <- -3
blocks <- split(seq_len(nrow(a)),a$chr)
for (i in blocks) x[i,] <- apply(x[i,,drop=FALSE],2,caTools::runmean,k=width)
x <- sweep(x,2,apply(x,2,median),"-")
x <- x-rowMeans(x[,ref,drop=FALSE])
a$mean_query_shift <- rowMeans(x[,!ref,drop=FALSE])
scores <- vapply(blocks,function(i) colMeans(x[i,,drop=FALSE]),numeric(ncol(x)))
colnames(scores) <- paste0("chr",names(blocks))
write_output("profiles",a)
write_output("cells",data.frame(cell=colnames(x),group=group,scores,row.names=NULL))
write_output("summary",list(n_genes=nrow(a),n_autosomes=length(blocks),window=width,
                            annotation=as.character(utils::packageVersion("org.Hs.eg.db"))))
