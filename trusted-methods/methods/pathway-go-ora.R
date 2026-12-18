# Differential response in one human cell population, followed by GO over-representation.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], condition = params[["condition-column"]])
paired <- params[["design"]] == "paired"
if (paired) columns["donor"] <- params[["donor-column"]]
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Check design columns.")
info <- meta[unname(columns)]
names(info) <- names(columns)
info[] <- lapply(info, as.character)
if (any(vapply(info, function(v) anyNA(v) || any(!nzchar(trimws(v))), logical(1)))) stop("Missing design labels.")
sample_id <- info$sample_id
info <- unique(info)
if (anyDuplicated(info$sample_id)) stop("Conflicting labels within sample.")
rownames(info) <- info$sample_id
info$n_cells <- as.integer(table(sample_id)[info$sample_id])
if (any(info$n_cells < params[["min-cells"]])) stop("Too few cells per sample.")
arms <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(arms) || !setequal(info$condition, arms) || min(table(info$condition)) < 3) {
  stop("Use two conditions with at least three samples each.")
}
info$group <- factor(info$condition, levels = arms)
if (paired) {
  if (any(table(info$donor, info$group) != 1)) stop("Need exactly one sample per condition per donor.")
  design <- model.matrix(~ factor(donor) + group, info)
} else {
  design <- model.matrix(~ group, info)
}
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
indicator <- Matrix::sparseMatrix(i = seq_along(sample_id), j = match(sample_id, info$sample_id), x = 1)
bulk <- as.matrix(counts[, rownames(meta), drop = FALSE] %*% indicator)
colnames(bulk) <- info$sample_id
if (any(colSums(bulk) == 0)) stop("Empty sample library.")
y <- edgeR::DGEList(counts = bulk)
keep <- edgeR::filterByExpr(y, design = design)
if (sum(keep) < 10 || any(colSums(bulk[keep, , drop = FALSE]) == 0)) stop("Too few expressed genes.")
y <- edgeR::calcNormFactors(y[keep, , keep.lib.sizes = FALSE])
weighted <- limma::voom(y, design, plot = FALSE)
fit <- limma::eBayes(limma::lmFit(weighted,design))
p <- fit$p.value[,ncol(design)]
if (any(!is.finite(p))) stop("Invalid gene tests.")
mapping <- suppressMessages(AnnotationDbi::select(org.Hs.eg.db::org.Hs.eg.db,keys=rownames(weighted),
                                                 keytype="SYMBOL",columns="ENTREZID"))
mapping <- unique(mapping[!is.na(mapping$ENTREZID),])
unique_id <- function(x) !(duplicated(x) | duplicated(x,fromLast=TRUE))
mapping <- mapping[unique_id(mapping$SYMBOL) & unique_id(mapping$ENTREZID),]
if (nrow(mapping)<100 || nrow(mapping)<nrow(weighted)/2) stop("Require at least 100 mapped genes and 50% unique human symbol coverage.")
i <- match(mapping$SYMBOL,rownames(weighted))
mapping$logFC <- fit$coefficients[i,ncol(design)]
mapping$gene_FDR <- stats::p.adjust(p,"BH")[i]
direction <- params[["direction"]]
mapping$selected <- mapping$gene_FDR<params[["fdr"]] &
  (if (direction=="up") mapping$logFC>0 else mapping$logFC<0)
universe <- mapping$ENTREZID
hits <- universe[mapping$selected]
if (length(hits)<3 || length(hits)==length(universe)) stop("Need three or more selected genes and a nonempty background of other genes.")
# limma goana hypergeometric branch. Restrict the database query to the tested universe.
go <- suppressMessages(AnnotationDbi::select(org.Hs.eg.db::org.Hs.eg.db,keys=universe,
      keytype="ENTREZID",columns=c("GOALL","ONTOLOGYALL")))
go <- go[!is.na(go$GOALL) & go$ONTOLOGYALL %in% params[["ontology"]],]
terms <- lapply(split(go$ENTREZID,go$GOALL),unique)
size <- lengths(terms)
terms <- terms[size>=params[["min-size"]] & size<=params[["max-size"]]]
if (!length(terms)) stop("No GO terms within size limits.")
n <- lengths(terms)
overlap <- vapply(terms,function(ids) sum(ids %in% hits),integer(1))
prob <- stats::phyper(overlap-1,length(hits),length(universe)-length(hits),n,lower.tail=FALSE)
titles <- suppressMessages(AnnotationDbi::select(GO.db::GO.db,keys=names(terms),keytype="GOID",columns="TERM"))
results <- data.frame(go_id=names(terms),term=titles$TERM[match(names(terms),titles$GOID)],
                      size=n,overlap=overlap,fold_enrichment=overlap*length(universe)/(n*length(hits)),
                      p_value=prob,FDR=stats::p.adjust(prob,"BH"))
write_output("results",results[order(results$FDR,results$p_value),])
write_output("genes",mapping)
write_output("summary",list(n_tested=length(p),n_mapped=length(universe),n_selected=length(hits),
                            n_significant=sum(results$FDR<.05)))
