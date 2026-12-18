suppressPackageStartupMessages(library(SeuratObject))
set.seed(58)
meta <- do.call(rbind,lapply(1:32,function(i) {
  x <- runif(30,5,40)
  y <- runif(30,5,95)
  data.frame(field=paste0("f",i),donor=((i-1)%%16)%/%2+1,arm=if(i<=16) "ref" else "test",
             type=rep(c("A","B"),each=30),x=c(x,x+if(i<=16) 52 else 1),y=c(y,y))
}))
rownames(meta) <- paste0("cell",seq_len(nrow(meta)))
obj <- CreateSeuratObject(matrix(1,2,nrow(meta),dimnames=list(c("g","h"),rownames(meta))),meta.data=meta)
run <- function(a,mode="paired") {
  inputs <- list(analysis=a)
  params <- list("field-column"="field","donor-column"="donor","condition-column"="arm",
                 "cell-type-column"="type","x-column"="x","y-column"="y",first="A",second="B",
                 reference="ref",test="test",design=mode,xmin=0,xmax=100,ymin=0,ymax=100,
                 radius=5,"min-cells"=10,permutations=1999)
  seed <- 27
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-cross-l.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
stopifnot(z$summary$n_donors==8,nrow(z$donors)==16,z$results$effect>5,z$summary$p_value<.03,
          all(z$fields$centered_L[z$fields$condition=="ref"] == -5),
          grepl("independent",tryCatch(run(obj,"independent"),error=conditionMessage)))
obj$donor <- paste(obj$donor,obj$arm)
stopifnot(run(obj,"independent")$summary$p_value<.01,
          grepl("complete pairs",tryCatch(run(obj),error=conditionMessage)))
