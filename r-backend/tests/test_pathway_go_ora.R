suppressPackageStartupMessages(library(SeuratObject))
set.seed(43)
symbols <- AnnotationDbi::keys(org.Hs.eg.db::org.Hs.eg.db,keytype="SYMBOL")
genes <- c(paste0("RPL",3:38),sample(grep("^[A-Z][A-Z0-9]+$",symbols,value=TRUE),700),paste0("fake",1:30))
genes <- unique(genes)
x <- matrix(rnbinom(length(genes)*240,mu=runif(length(genes),4,30),size=4),length(genes),
            dimnames=list(genes,paste0("c",1:240)))
x[1:36,121:240] <- x[1:36,121:240]*4
a <- CreateSeuratObject(x)
a$sample <- rep(1:12,each=20)
a$donor <- rep(1:6,each=20,times=2)
a$group <- rep(c("A","B"),each=120)
run <- function(object,mode="paired",direction="up") {
  inputs <- list(analysis=object)
  params <- list("sample-column"="sample","condition-column"="group","donor-column"="donor",
    reference="A",test="B",design=mode,"min-cells"=10,direction=direction,ontology="CC",
    "min-size"=5,"max-size"=200,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/pathway-go-ora.R",envir=environment())
  out
}
out <- run(a)
r <- out$results
print(out$summary)
print(head(r,3))
hit <- subset(r,go_id=="GO:0005840")
with(out$summary,stopifnot(nrow(hit)==1,hit$FDR<.001,n_selected>=20,n_mapped<n_tested,
  abs(log(hit$p_value)-log(phyper(hit$overlap-1,hit$size,n_mapped-hit$size,n_selected,lower.tail=FALSE)))<1e-6,
  any(r$overlap==0),isTRUE(all.equal(r$FDR,p.adjust(r$p_value,"BH")))))
stopifnot(inherits(try(run(a[,1:220]),silent=TRUE),"try-error"))
a$group <- ifelse(a$group=="A","B","A")
a$donor <- a$sample
other <- run(a,"independent","down")
stopifnot(any(other$results$go_id=="GO:0005840" & other$results$FDR<.001))
rownames(x) <- paste0("fakegene",seq_len(nrow(x)))
bad <- CreateSeuratObject(x,meta.data=a[[]])
stopifnot(inherits(try(run(bad,"independent"),silent=TRUE),"try-error"))
