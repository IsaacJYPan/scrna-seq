suppressPackageStartupMessages(library(SeuratObject))
set.seed(813)
d <- expand.grid(donor=1:24,arm=0:1,section=1:3)
d$p <- plogis(-2+1.2*d$arm+rnorm(24,sd=.5)[d$donor]+rnorm(nrow(d),sd=.4))
i <- rep(seq_len(nrow(d)),each=120)
a <- CreateSeuratObject(matrix(1,2,length(i),dimnames=list(c("X","Y"),paste0("c",seq_along(i)))))
a$donor <- d$donor[i]
a$condition <- c("pre","post")[d$arm[i]+1]
a$field <- as.character(i)
a$niche <- ifelse(runif(length(i))<d$p[i],"T","other")
run <- function(o,mode="paired") {
  inputs <- list(analysis=o)
  params <- list("niche-column"="niche","donor-column"="donor","condition-column"="condition",
                 "field-column"="field","min-cells"=30,reference="pre",test="post",target="T",design=mode)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/niche-glmm.R",envir=environment())
  out
}
z <- run(a)
print(z$contrast)
stopifnot(z$summary$n_donors==24,z$summary$n_fields==144,abs(log(z$summary$odds_ratio)-1.2)<.25,
          z$summary$p_value<.001,inherits(try(run(a,"independent"),silent=TRUE),"try-error"))
a$donor <- paste(a$donor,a$condition)
s <- run(a,"independent")
print(s$contrast)
stopifnot(s$summary$n_donors==48,abs(log(s$summary$odds_ratio)-1.2)<.25)
a$field[1] <- a$field[121]
stopifnot(inherits(try(run(a,"independent"),silent=TRUE),"try-error"))
