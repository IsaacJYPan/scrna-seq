suppressPackageStartupMessages(library(SeuratObject))
set.seed(847)
id <- rep(1:16,each=20)
mu <- matrix(rgamma(400*16,shape=20,rate=5),400)
x <- matrix(rnbinom(400*320,mu=mu[,id],size=5),400,dimnames=list(paste0("g",1:400),paste0("c",1:320)))
x[1:12,id==5] <- x[1:12,id==5]+2000
a <- CreateSeuratObject(x)
a$donor <- paste0("D",id)
a$group <- ifelse(id>8,"test","ref")
a$age <- id+25
a$batch <- rep(c("a","b"),8)[id]
run <- function(o,mode="groups",batch="") {
  inputs <- list(analysis=o)
  params <- list("sample-column"="donor","exposure-column"=if(mode=="groups") "group" else "age",
                 "batch-column"=batch,design=mode,reference="ref",test="test","min-cells"=10)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/donor-influence.R",envir=environment())
  out
}
z <- run(a)
print(head(z$samples,3))
print(head(z$genes,3))
j <- match(paste0("g",1:12),z$genes$gene)
stopifnot(all(z$genes$donor[j]=="D5"),all(z$genes$raw_count[j]==rowSums(x[1:12,id==5])),
          z$samples$sample_id[1]=="D5",z$samples$n_above[1]>=10,abs(sum(z$samples$leverage)-2)<1e-8,
          abs(z$summary$reference_distance-qf(.99,2,14))<1e-8)
w <- run(a,"continuous","batch")
print(head(w$samples,2))
stopifnot(abs(sum(w$samples$leverage)-3)<1e-8,w$samples$sample_id[1]=="D5")
a$batch <- a$group
stopifnot(grepl("Confounded",tryCatch(run(a,batch="batch"),error=conditionMessage)))
a$group[1] <- "test"
stopifnot(grepl("Conflicting",tryCatch(run(a),error=conditionMessage)))
