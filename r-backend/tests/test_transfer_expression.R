source("r-backend/tests/reference_fixture.R")
set.seed(53)
x <- matrix(rpois(500*400, 2), 500, dimnames = list(paste0("G",1:500), paste0("cell",1:400)))
a <- seq_len(ncol(x)) %% 2 == 0
x[1:70,a] <- x[1:70,a] + 8
x[71:140,!a] <- x[71:140,!a] + 8
ref <- x[,1:200]
q <- x[,201:400]
colnames(q) <- colnames(ref)
labels <- data.frame(barcode=colnames(ref),cell_type=ifelse(a[1:200],"A","B"))
ref <- rbind(ref,Marker=ifelse(a[1:200],50,0))
obj <- load_bundle(ref,q,labels,gene="Marker")
stopifnot(!"Marker" %in% rownames(obj),all(is.na(obj$projection_counts[201:400])))
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("role-column"="role",dims=10)
  seed <- 23
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/transfer-expression.R",envir=environment())
  out
}
out <- run(obj)
v <- out$predictions$predicted_log_expression
print(cor(v,as.numeric(a[201:400])))
stopifnot(cor(v,as.numeric(a[201:400]))>.95,all(out$predictions$cell==colnames(obj)[201:400]))
obj$projection_counts[201] <- 1
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"),
          inherits(try(load_bundle(ref,q,labels,gene="missing"),silent=TRUE),"try-error"))
