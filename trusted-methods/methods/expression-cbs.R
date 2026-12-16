# Circular binary segmentation on pooled expression ratios within one specimen.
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
if (length(symbols)<250) stop("Too few matched human symbols.")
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
a <- a[!duplicated(a[c("chr","pos")]),]
a <- a[as.integer(table(a$chr)[as.character(a$chr)])>=50,]
if (length(unique(a$chr))<5) stop("Require five autosomes with at least 50 loci each.")
pool <- function(sel) Matrix::rowSums(counts[a$gene,sel,drop=FALSE])/sum(depth[sel])*1e6
ratio <- log2((pool(!ref)+1)/(pool(ref)+1))
ratio <- ratio-stats::median(ratio)
if (!all(is.finite(ratio)) || stats::mad(diff(ratio))==0) stop("Insufficient variation in adjacent ratios.")
set.seed(2026)
profile <- DNAcopy::CNA(ratio,chrom=a$chr,maploc=a$pos,sampleid="query",presorted=TRUE)
fit <- DNAcopy::segment(DNAcopy::smooth.CNA(profile),min.width=5,verbose=0)
s <- fit$output
segments <- data.frame(chr=s$chrom,start=s$loc.start,end=s$loc.end,genes=s$num.mark,
                       log2_shift=s$seg.mean)
if (sum(segments$genes)!=nrow(a) || any(!is.finite(segments$log2_shift))) stop("Incomplete segmentation.")
write_output("summary",list(n_genes=nrow(a),n_segments=nrow(segments),n_autosomes=length(unique(a$chr))))
write_output("segments",segments)
write_output("loci",data.frame(a,log2_shift=unname(ratio),segment=rep(seq_len(nrow(s)),s$num.mark)))
