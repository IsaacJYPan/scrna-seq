suppressPackageStartupMessages(library(SeuratObject))
set.seed(90)
id <- rep(1:36,each=15)
donor <- ceiling(id/3)
time <- c(0,2,10)[(id-1)%%3+1]
arm <- ifelse(donor<=6,"A","B")
x <- matrix(rnbinom(500*540,mu=runif(500,4,20),size=8),500,dimnames=list(paste0("g",1:500),paste0("c",1:540)))
x[1,time==2 & arm=="B"] <- 4*x[1,time==2 & arm=="B"]
x[2,time==2] <- 4*x[2,time==2]
x[3,arm=="B"] <- 5*x[3,arm=="B"]
a <- CreateSeuratObject(x)
a$id <- id
a$donor <- donor
a$time <- time
a$arm <- arm
run <- function(a,reverse=FALSE) {
  inputs <- list(analysis=a)
  params <- list("sample-column"="id","donor-column"="donor","time-column"="time","condition-column"="arm",
                 reference=if(reverse) "B" else "A",test=if(reverse) "A" else "B","min-cells"=10,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/timecourse-interaction.R",envir=environment())
  out
}
out <- run(a)
r <- out$results
r <- r[match(c("g1","g2","g3"),r$gene),]
print(r)
reverse <- run(a,TRUE)$results
stopifnot(identical(out$contrasts$time,c(2,10)),r$adj.P.Val[1]<.001,r$change1[1]>1.5,
          abs(r$change2[1])<.3,all(r$adj.P.Val[2:3]>.05),
          abs(reverse$change1[reverse$gene=="g1"]+r$change1[1])<1e-6)
reject <- function(a) stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
reject(a[,id!=1])
reject(a[,donor>4])
a$arm[id==1] <- "B"
reject(a)
