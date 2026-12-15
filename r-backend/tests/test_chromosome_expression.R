suppressPackageStartupMessages(library(SeuratObject))
set.seed(93)
db <- org.Hs.eg.db::org.Hs.eg.db
a <- AnnotationDbi::select(db,keys=AnnotationDbi::keys(db,"SYMBOL"),columns="CHRLOC",keytype="SYMBOL")
a <- unique(a[a$CHRLOCCHR %in% as.character(1:22) & grepl("^[A-Z][A-Z0-9]+$",a$SYMBOL),c("SYMBOL","CHRLOCCHR")])
a <- a[!duplicated(a$SYMBOL) & !duplicated(a$SYMBOL,fromLast=TRUE),]
genes <- unlist(lapply(1:7,function(k) head(a$SYMBOL[a$CHRLOCCHR==k],150)))
stopifnot(length(genes)==1050)
x <- matrix(rpois(1050*60,20),1050,dimnames=list(genes,paste0("c",1:60)))
x[1:150,31:60] <- 2*x[1:150,31:60]
x[151:300,31:60] <- floor(x[151:300,31:60]/2)
obj <- CreateSeuratObject(x[sample(1050),])
obj$group <- rep(c("ref","query"),each=30)
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("group-column"="group",reference="ref",query="query","half-window"=50,cutoff=.1)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/chromosome-expression.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
s <- z$cells
print(colMeans(s[31:60,3:9]))
stopifnot(all(s$chr1[31:60]>.7),all(s$chr2[31:60]< -.7),max(abs(colMeans(s[1:30,3:9])))<1e-8,
          max(abs(colMeans(s[31:60,5:9])))<.1,all(diff(z$profiles$pos[z$profiles$chr==1])>=0),
          grepl("two groups",tryCatch(run(obj[,1:31]),error=conditionMessage)),
          grepl("symbols",tryCatch(run(obj[1:10,]),error=conditionMessage)))
