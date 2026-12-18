suppressPackageStartupMessages(library(SeuratObject))
set.seed(93)
db <- org.Hs.eg.db::org.Hs.eg.db
a <- AnnotationDbi::select(db,keys=AnnotationDbi::keys(db,"SYMBOL"),columns="CHRLOC",keytype="SYMBOL")
a <- unique(a[a$CHRLOCCHR %in% as.character(1:22) & grepl("^[A-Z][A-Z0-9]+$",a$SYMBOL),c("SYMBOL","CHRLOCCHR")])
a <- a[!duplicated(a$SYMBOL) & !duplicated(a$SYMBOL,fromLast=TRUE),]
genes <- unlist(lapply(1:7,function(k) head(a$SYMBOL[a$CHRLOCCHR==k],150)))
stopifnot(length(genes)==1050)
x <- matrix(rpois(1050*60,20),1050,dimnames=list(genes,paste0("c",1:60)))
loc <- AnnotationDbi::select(db,keys=genes[1:150],columns="CHRLOC",keytype="SYMBOL")
loc <- loc[order(abs(loc$CHRLOC)),]
ordered <- unique(loc$SYMBOL)
x[ordered[46:105],31:60] <- 2*x[ordered[46:105],31:60]
x[151:300,31:60] <- floor(x[151:300,31:60]/2)
obj <- CreateSeuratObject(x[sample(1050),])
obj$group <- rep(c("ref","query"),each=30)
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("group-column"="group",reference="ref",query="query",cutoff=.1)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/expression-cbs.R",envir=environment())
  out
}
z <- run(obj)
s <- z$segments
print(s)
gain <- subset(s,chr==1 & log2_shift>.8)
stopifnot(nrow(gain)==1, abs(gain$genes-60)<=3, all(s$log2_shift[s$chr==2]< -.8),
          max(abs(s$log2_shift[s$chr>2]))<.15, sum(s$genes)==nrow(z$loci),
          grepl("two groups",tryCatch(run(obj[,1:31]),error=conditionMessage)),
          grepl("symbols",tryCatch(run(obj[1:10,]),error=conditionMessage)))
