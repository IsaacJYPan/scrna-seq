suppressPackageStartupMessages(library(Seurat))
set.seed(98)
rna <- matrix(rpois(400*300,3),300,dimnames=list(paste0("g",1:300),paste0("c",1:400)))
adt <- matrix(rpois(400*30,5),30,dimnames=list(paste0("p",1:30),colnames(rna)))
a <- rep(c(TRUE,FALSE),each=200)
b <- rep(c(TRUE,FALSE),each=100,times=2)
rna[1:50,a] <- rna[1:50,a]+20
rna[51:100,!a] <- rna[51:100,!a]+20
adt[1:10,b] <- adt[1:10,b]+100
adt[11:20,!b] <- adt[11:20,!b]+100
original_rna <- rna
original_adt <- adt
# Add a shared marker block for each paired RNA/ADT state.
state <- as.integer(interaction(a,b))
for (k in 1:4) {
  rna[100+(k-1)*20+1:20,state==k] <- rna[100+(k-1)*20+1:20,state==k]+10
  adt[20+(k-1)*2+1:2,state==k] <- adt[20+(k-1)*2+1:2,state==k]+30
}
obj <- CreateSeuratObject(rna)
run <- function(x, dims=5) {
  inputs <- list(analysis=x)
  params <- list("rna-dims"=10,"adt-dims"=dims,resolution=.6)
  seed <- 31
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/multimodal-wnn.R",envir=environment())
  out
}
stopifnot(grepl("ADT",tryCatch(run(obj),error=conditionMessage)))
obj[["ADT"]] <- CreateAssay5Object(counts=adt[,400:1])
z <- run(obj)
print(z$summary)
tab <- table(z$analysis$wnn_cluster,interaction(a,b))
print(tab)
stopifnot(sum(apply(tab,1,max))>360,nrow(tab)<=8,
          all(abs(z$analysis$wnn_rna_weight+z$analysis$wnn_adt_weight-1)<1e-6),
          identical(Idents(obj),Idents(z$analysis)),
          grepl("more proteins",tryCatch(run(obj,30),error=conditionMessage)))

# Independent splits can favor one modality. Check valid weights without
# assuming the joint graph must recover the cross-product of unrelated labels.
orthogonal <- CreateSeuratObject(original_rna)
orthogonal[["ADT"]] <- CreateAssay5Object(counts=original_adt)
w <- run(orthogonal)$analysis$wnn_rna_weight
stopifnot(length(w)==400,all(is.finite(w)),all(w>=0 & w<=1),sd(w)>0)
