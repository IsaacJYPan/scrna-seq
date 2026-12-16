suppressPackageStartupMessages(library(SeuratObject))
set.seed(402)
id <- rep(1:40,each=20)
signals <- scale(matrix(rnorm(120),40))
mu <- matrix(4,500,40)
for (i in 1:3) mu[(i-1)*50+1:50,] <- rep(3*exp(.7*signals[,i]),each=50)
counts <- matrix(rnbinom(500*length(id),mu=mu[,id],size=5),500,
                 dimnames=list(paste0("g",1:500),paste0("c",seq_along(id))))
obj <- CreateSeuratObject(counts)
obj$donor <- paste0("D",id)
run <- function(o,power=12) {
  inputs <- list(analysis=o)
  seed <- 445
  params <- list("donor-column"="donor","min-cells"=10,"max-genes"=400,"module-size"=25,power=power)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/network-wgcna.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
g <- z$genes[match(paste0("g",1:150),z$genes$gene),]
tab <- table(rep(1:3,each=50),g$module)
print(tab)
best <- colnames(tab)[max.col(tab)]
stopifnot(!"0" %in% best,length(unique(best))==3,all(apply(tab,1,max)>45),
          median(g$kME)>.85,identical(z$eigengenes$donor,paste0("D",1:40)),
          all(abs(diag(stats::cor(signals,z$eigengenes[paste0("ME",best)])))>.95),
          grepl("20 independent",tryCatch(run(obj[,1:300]),error=conditionMessage)),
          grepl("expressed",tryCatch(run(obj[1:50,]),error=conditionMessage)))
# Assess sensitivity to weaker soft thresholding without assuming all modules persist.
alt <- run(obj,8)
print(alt$summary)
stopifnot(alt$summary$n_modules>=2,sum(alt$genes$module==0)==alt$summary$n_unassigned,
          all(is.na(alt$genes$kME[alt$genes$module==0])))
