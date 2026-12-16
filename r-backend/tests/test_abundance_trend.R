suppressPackageStartupMessages(library(SeuratObject))
set.seed(31)
m <- do.call(rbind,lapply(1:20,function(i) {
  sex <- i%%2
  a <- 20+4*i+10*sex+sample(-4:4,1)
  b <- 110-4*i+sample(-4:4,1)
  d <- if(i==1) 0 else sample(10:20,1)
  data.frame(type=rep(LETTERS[1:4],c(a,b,200-a-b-d,d)),sample=paste0("s",i),dose=i,sex=sex,donor=paste0("D",i))
}))
x <- matrix(1,2,nrow(m),dimnames=list(c("x","y"),rownames(m)))
run <- function(meta,adjust="sex") {
  inputs <- list(analysis=CreateSeuratObject(x,meta.data=meta))
  params <- list("cluster-column"="type","sample-column"="sample","predictor-column"="dose","adjust-column"=adjust,"donor-column"="donor")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/abundance-trend.R",envir=environment())
  out
}
out <- run(m)
r <- out$results
print(r)
p <- table(m$sample,m$type)[,1]/2
info <- unique(m[c("sample","dose","sex")])
info <- info[match(names(p),info$sample),]
stopifnot(abs(coef(lm(p~dose+sex,info))[2]-r$percentage_points_per_unit[r$type=="A"])<1e-8,
          all(r$FDR[r$type %in% c("A","B")]<.001),sum(out$proportions$proportion==0)==1)
reject <- function(a) stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
reject(transform(m,donor="one"))
reject(transform(m,dose=rep(1:4,length.out=nrow(m))))
reject(transform(m,dose=ceiling(dose/4),sex=ceiling(dose/4)))
reject(transform(m,dose="bad"))
stopifnot(run(m,"")$summary$n_significant>=2)
