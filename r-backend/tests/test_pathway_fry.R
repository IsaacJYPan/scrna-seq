suppressPackageStartupMessages(library(SeuratObject))
set.seed(7)
x <- matrix(rpois(300*240,10),300,dimnames=list(paste0("g",1:300),paste0("c",1:240)))
x[1:15,121:240] <- x[1:15,121:240] * 3
x[16:30,1:120] <- x[16:30,1:120] * 3
a <- CreateSeuratObject(x)
a$sample <- rep(1:12,each=20)
a$donor <- rep(1:6,each=20,times=2)
a$group <- rep(c("A","B"),each=120)
sets <- paste0("High:",paste0("g",1:15,collapse=","),";Low:",paste0("g",16:30,collapse=","))
run <- function(object, mode="paired", signatures=sets) {
  inputs <- list(analysis=object)
  params <- list("sample-column"="sample","condition-column"="group","donor-column"="donor",
    reference="A",test="B",design=mode,"min-cells"=10,"gene-sets"=signatures,"min-genes"=3,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/pathway-fry.R", envir=environment())
  out$results
}
sets <- paste0(sets,";Mixed:",paste0("g",1:30,collapse=","))
r <- run(a)
print(r)
stopifnot(identical(r$Direction[1:2],c("Up","Down")),all(r$FDR[1:2]<.01),
          r$FDR.Mixed[3]<.01,r$PValue.Mixed[3]<r$PValue[3],
          isTRUE(all.equal(c(r$FDR,r$FDR.Mixed),p.adjust(c(r$PValue,r$PValue.Mixed),"BH"))),
          grepl("exactly",tryCatch(run(a[,1:220]),error=conditionMessage)),
          grepl("measured",tryCatch(run(a,signatures="Missing:Z,X,Q"),error=conditionMessage)))
a$donor <- a$sample
s <- run(a,"independent",strsplit(sets,";",fixed=TRUE)[[1]][1])
stopifnot(s$Direction=="Up",s$FDR<.01)
