suppressPackageStartupMessages(library(SeuratObject))
set.seed(983)
x <- rep(-4:4,each=4)
batch <- rep(c("a","b"),18)
mu <- matrix(3,200,length(x))
mu[1:8,] <- rep(1+12*exp(-x^2/4),each=8)
mu[9:16,] <- rep(2*2^(x*.45),each=8)
mu[17:24,batch=="a"] <- 10
counts <- matrix(rnbinom(length(mu)*20,mu=mu[,rep(1:36,each=20)],size=2),200,
                 dimnames=list(paste0("g",1:200),paste0("c",1:720)))
o <- CreateSeuratObject(counts)
o$id <- rep(1:36,each=20)
o$exposure <- rep(x,each=20)
o$batch <- rep(batch,each=20)
run <- function(obj,b="batch") {
  inputs <- list(analysis=obj)
  params <- list("sample-column"="id","exposure-column"="exposure","batch-column"=b,"min-cells"=10,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/pseudobulk-curvature.R",envir=environment())
  out
}
z <- run(o)
r <- z$results
print(head(r,14))
stopifnot(all(r$FDR[match(paste0("g",1:8),r$gene)]<1e-6),
  all(abs(r$peak[1:8])<=1),median(r$FDR[match(paste0("g",9:16),r$gene)])>.05,
  all(z$profiles$log2_change[z$profiles$exposure==-4]==0),
  run(o,"")$summary$n_samples==36)
bad <- o
bad$batch <- as.character(o$exposure)
stopifnot(grepl("Confounded",tryCatch(run(bad),error=conditionMessage)))
bad$exposure[1] <- 1
stopifnot(grepl("conflicting",tryCatch(run(bad),error=conditionMessage)),
          grepl("twelve",tryCatch(run(o[,1:200]),error=conditionMessage)))
