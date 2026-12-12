#!/usr/bin/env Rscript
# Spots and the slide picture must share one orientation: a spot drawn at its
# tissue_embedding() position has to land on its own pixel of the picture.
suppressPackageStartupMessages(library(Seurat))
runtime <- new.env(parent = globalenv())
sys.source(file.path("r-backend", "plumber.R"), envir = runtime)

height <- 40L; width <- 60L; lowres <- 0.1
spots <- data.frame(imagerow = c(100, 300, 250), imagecol = c(500, 200, 450), row.names = c("A", "B", "C"))
pixels <- array(1, c(height, width, 3L))
for (i in seq_len(nrow(spots))) pixels[spots$imagerow[i] * lowres, spots$imagecol[i] * lowres, ] <- c(i / 10, 0, 0)
counts <- Matrix::Matrix(matrix(1, 4, 3, dimnames = list(paste0("G", 1:4), rownames(spots))), sparse = TRUE)

section <- function(columns, orientation) {
  object <- CreateSeuratObject(counts, assay = "Spatial")
  fov <- CreateFOV(setNames(spots[, columns], c("x", "y")), type = "centroids", radius = 5, assay = "Spatial", key = "slice1_")
  object[["slice1"]] <- new("VisiumV2", boundaries = fov@boundaries, molecules = fov@molecules, assay = "Spatial",
    key = "slice1_", image = pixels, scale.factors = scalefactors(5, 5, 1, lowres), coords_x_orientation = orientation)
  object
}

check <- function(object) {
  at <- runtime$tissue_embedding(object)
  stopifnot(identical(unname(at[rownames(spots), 1L]), spots$imagecol), identical(unname(at[rownames(spots), 2L]), spots$imagerow))
  picture <- runtime$tissue_picture(object)
  stopifnot(picture$width == width / lowres, picture$height == height / lowres)
  drawn <- png::readPNG(base64enc::base64decode(picture$png_base64))
  for (i in seq_len(nrow(spots))) {
    row <- at[rownames(spots)[i], 2L] / picture$height * nrow(drawn)
    column <- at[rownames(spots)[i], 1L] / picture$width * ncol(drawn)
    stopifnot(abs(drawn[round(row), round(column), 1L] - i / 10) < 0.01)
  }
}
check(section(c("imagecol", "imagerow"), "horizontal"))
check(section(c("imagerow", "imagecol"), "vertical"))

# A picture larger than the limit is thinned but still covers the same area.
small <- runtime$tissue_picture(section(c("imagecol", "imagerow"), "horizontal"), max_side = 20L)
stopifnot(small$width == width / lowres, max(dim(png::readPNG(base64enc::base64decode(small$png_base64)))[1:2]) <= 20L)

plain <- CreateSeuratObject(counts)
stopifnot(is.null(runtime$tissue_picture(plain)))
cat("tissue image tests passed\n")
