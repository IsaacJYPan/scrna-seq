suppressPackageStartupMessages(library(SeuratObject))
set.seed(29)
sample_id <- rep(1:18,each=20)
arm <- rep(c("start","middle","end"),each=120)
donor <- (sample_id-1)%%6+1
x <- matrix(rnbinom(300*360,mu=5,size=4),300,dimnames=list(paste0("g",1:300),paste0("c",1:360)))
x[1,arm=="middle"] <- x[1,arm=="middle"]+40
x[2,donor==1] <- x[2,donor==1]+20
a <- CreateSeuratObject(x)
a$sample <- sample_id
a$arm <- arm
a$block <- donor
run <- function(a,mode="matched",block="block") {
  inputs <- list(analysis=a)
  params <- list("sample-column"="sample","group-column"="arm","block-column"=block,design=mode,
                 "min-cells"=10,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/pseudobulk-lrt.R",envir=environment())
  out
}
z <- run(a)
print(head(z$results,2))
stopifnot(z$summary$df==2,z$results$gene[1]=="g1",z$results$padj[1]<.001,
          z$results$padj[z$results$gene=="g2"]>.05,
          grepl("every donor",tryCatch(run(a[,21:360]),error=conditionMessage)))
a$block <- arm
stopifnot(grepl("Confounded",tryCatch(run(a,"independent"),error=conditionMessage)))
a$block <- sample_id%%2
# Independent samples with a broad mean range and sample-specific variation.
set.seed(90)
means <- exp(seq(log(.2),log(35),length.out=300))
sample_means <- outer(means,rep(1,18))*matrix(exp(rnorm(300*18,sd=.15)),300)
sample_means[1,] <- ifelse(1:18 %in% 7:12,25,3)
x[] <- rnbinom(length(x),mu=sample_means[,sample_id],size=5)
b <- CreateSeuratObject(x)
b$sample <- sample_id
b$arm <- arm
b$block <- sample_id%%2
for (block in c("block","")) {
  u <- run(b,"independent",block)$results
  print(head(u,2))
  stopifnot(u$gene[1]=="g1",u$padj[1]<.001,!u$dispersion_at_bound[1])
}
