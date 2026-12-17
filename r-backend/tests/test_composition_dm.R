set.seed(71)
generate <- function(alpha) {
  p <- rgamma(3,shape=alpha)
  as.vector(rmultinom(1,200,p))
}
x <- t(vapply(1:60,function(i) generate(if (i<=30) c(14,5,6) else c(5,14,6)),integer(3)))
meta <- data.frame(sample_id=rep(1:60,each=200),donor=rep(1:60,each=200),
                   condition=rep(c("A","B"),each=6000),cell_type=rep(rep(LETTERS[1:3],60),as.vector(t(x))))
run <- function(m) {
  cells <- paste0("cell",seq_len(nrow(m)))
  rownames(m) <- cells
  x <- matrix(1,2,nrow(m),dimnames=list(c("G1","G2"),cells))
  inputs <- list(analysis=SeuratObject::CreateSeuratObject(x,meta.data=m))
  params <- list("sample-column"="sample_id","cluster-column"="cell_type",
                 "condition-column"="condition","donor-column"="donor","min-cells"=20)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/composition-dm.R",envir=environment())
  out
}
z <- run(meta)
print(z$summary)
print(z$results)
ll <- function(y,a) sum(lgamma(sum(a))-lgamma(rowSums(y)+sum(a))+
                         rowSums(lgamma(sweep(y,2,a,"+")))-sum(lgamma(a)))
null <- optim(log(c(5,5,5)),function(b) -ll(x,exp(b)),method="BFGS",control=list(reltol=1e-12))
target <- 2*(ll(x[1:30,],z$results$alpha[1:3])+ll(x[31:60,],z$results$alpha[4:6])+null$value)
stopifnot(abs(target-z$summary$likelihood_ratio)<.001,z$summary$df==3,z$summary$p_value<1e-6,
          max(abs(z$results$proportion-c(14,5,6,5,14,6)/25))<.1)
for (bad in list(transform(meta,donor=sample_id%%30),subset(meta,condition=="A"),
                 subset(meta,condition=="A" | cell_type!="C")))
  stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
same <- meta
same$cell_type <- rep(meta$cell_type[1:6000],2)
stopifnot(run(same)$summary$p_value>.99)
