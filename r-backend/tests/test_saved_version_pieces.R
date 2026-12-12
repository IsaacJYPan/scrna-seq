# A saved version kept in pieces by backend/storagePieces.js is rebuilt in R
# byte for byte. Run from the repository root; needs node on the PATH.
source("r-backend/lib/storage.R")
root <- tempfile("pieces-"); dir.create(root); Sys.setenv(STORAGE_ROOT = root)
set.seed(1)
value <- list(global = matrix(rpois(4e6, 1), 2000), raw = letters)
key <- "projects/proj_t/checkpoints/job_t/checkpoint.rds"
path <- validate_storage_key(key, for_write = TRUE)
atomic_save_rds(value, path)
before <- digest::digest(file = path, algo = "sha256")
script <- file.path(root, "pack.js")
writeLines("require(process.argv[2]).createLocalStorageProvider({root:process.argv[3]}).packCheckpoint(process.argv[4]).then(r=>{if(!r)process.exit(1)},e=>{console.error(e);process.exit(1)})", script)
stopifnot(system2("node", shQuote(c(script, normalizePath("backend/storage.js"), root, key))) == 0L, !file.exists(path))
seed <- .Random.seed
restored <- restore_saved_version(path)
stopifnot(identical(seed, .Random.seed), digest::digest(file = restored, algo = "sha256") == before,
          identical(readRDS(restored), value))
unlink(restored)
unlink(list.files(file.path(root, "projects/proj_t/checkpoints/pieces"), full.names = TRUE)[1])
stopifnot(inherits(try(restore_saved_version(path), silent = TRUE), "try-error"),
          identical(list.files(dirname(path)), "checkpoint.rds.pieces.json"))
# A connected computer keeps whole, compressed files.
Sys.setenv(CAIRN_COMPRESS_SAVED_VERSIONS = "1")
atomic_save_rds(value, path)
stopifnot(identical(readBin(path, "raw", 2L), as.raw(c(0x1f, 0x8b))), identical(readRDS(path), value))
cat("saved version pieces: ok\n")
