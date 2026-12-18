suppressPackageStartupMessages(library(SeuratObject))
set.seed(95)
sample_id <- rep(1:12,each=60)
type <- rep(c("A","B"),360)
x <- matrix(rnbinom(200*720,mu=5,size=4),200,
            dimnames=list(c("CXCL12","CXCR4",paste0("other",3:200)),paste0("c",1:720)))
x[1,sample_id>6 & type=="A"] <- x[1,sample_id>6 & type=="A"]+25
x[2,sample_id<=6 & type=="B"] <- x[2,sample_id<=6 & type=="B"]+20
a <- CreateSeuratObject(x)
a$sample <- sample_id
a$donor <- (sample_id-1)%%6
a$group <- ifelse(sample_id<=6,"base","treated")
a$type <- type
run <- function(o,mode="paired",reverse=FALSE) {
  inputs <- list(analysis=o)
  arms <- c("base","treated")
  if (reverse) arms <- rev(arms)
  params <- list("sample-column"="sample","donor-column"="donor","condition-column"="group",
    "cell-type-column"="type",reference=arms[1],test=arms[2],sender="A",receiver="B",
    design=mode,species="human","min-cells"=10)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-pseudobulk.R",envir=environment())
  out$results
}
r <- run(a)
print(r)
stopifnot(nrow(r)==1,r$ligand_logFC>2,r$receptor_logFC< -2,r$ligand_fdr<.01,r$receptor_fdr<.01,
          grepl("unique donors",tryCatch(run(a,"independent"),error=conditionMessage)),
          grepl("complete donor",tryCatch(run(a[,61:720]),error=conditionMessage)),
          grepl("Insufficient cells",tryCatch(run(a[, -seq(1,59,2)]),error=conditionMessage)))
a$donor <- sample_id
z <- run(a,"independent",TRUE)
stopifnot(z$ligand_logFC< -2,z$receptor_logFC>2)
