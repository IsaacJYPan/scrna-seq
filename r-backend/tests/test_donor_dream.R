suppressPackageStartupMessages(library(SeuratObject))
set.seed(430)
d <- rep(1:12,each=2)
region <- rep(c("A","B"),12)
id <- rep(1:24,each=20)
mu <- exp(matrix(rnorm(80*12,1.3,.23),80))[,d]
mu[1:6,d>6] <- mu[1:6,d>6]*4
mu[7:14,region=="A"] <- mu[7:14,region=="A"]*4
counts <- matrix(rnbinom(80*length(id),mu=mu[,id],size=2),80,dimnames=list(paste0("g",1:80),paste0("c",1:480)))
a <- CreateSeuratObject(counts)
a$id <- paste0("s",id)
a$donor <- d[id]
a$region <- region[id]
a$group <- ifelse(d[id]>6,"treated","control")
run <- function(o,adjust="region") {
  inputs <- list(analysis=o)
  params <- list("sample-column"="id","donor-column"="donor","condition-column"="group",
                 "region-column"=adjust,reference="control",test="treated","min-cells"=10,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/donor-dream.R",envir=environment())
  out
}
z <- run(a)
print(z$summary)
r <- z$results
print(head(r,8))
i <- match(paste0("g",1:6),r$gene)
stopifnot(all(r$logFC[i]>1.3),all(r$adj.P.Val[i]<.05),
          median(r$adj.P.Val[match(paste0("g",7:14),r$gene)])>.05,z$summary$n_donors==12,
          z$summary$n_samples==24,run(a,"")$summary$n_donors==12)
bad <- a
bad$group[1:20] <- "treated"
stopifnot(grepl("independent",tryCatch(run(bad),error=conditionMessage)))
bad <- a
bad$region <- bad$group
stopifnot(grepl("distinct regions",tryCatch(run(bad),error=conditionMessage)),
          grepl("two samples",tryCatch(run(a[,21:480]),error=conditionMessage)))
