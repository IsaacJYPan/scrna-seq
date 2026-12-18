# ── Session ID ────────────────────────────────────────────────────
# Generated fresh on every R process start. Used by the frontend to
# detect restarts so cached pipeline steps are re-executed in R.
r_runtime_instance_id <- paste0(format(Sys.time(), "%Y%m%d%H%M%S"), "-",
                                paste0(sample(c(letters, 0:9), 16, replace = TRUE), collapse = ""))
r_session_id <- r_runtime_instance_id
r_execution_generation <- digest::digest(r_runtime_instance_id, algo = "sha256", serialize = FALSE)
r_execution_order <- 0
cat("[R] Session ID:", r_session_id, "\n")

# Holds the physical Seurat object for stateful processing
global_obj <- NULL
# Holds the unfiltered starting point for the current object (for non-destructive QC re-runs)
raw_obj <- NULL

# These revisions belong to the private live session, never the scientific object.
# A trusted checkpoint load establishes a clean baseline; legacy imports have no baseline.
live_revision <- 0
live_saved_revision <- NULL
# Fingerprints of the saved version this session continues from (versionChanges.R).
live_saved_parts <- NULL

# The analysis R just saved, kept for a few minutes by its checksum. Opening that
# saved version, which follows every save, then reuses it instead of reading the
# file back (identical bytes, so identical content).
just_saved_checkpoint <- NULL
JUST_SAVED_CHECKPOINT_SECONDS <- 300

remember_saved_checkpoint <- function(checksum, global, raw) {
  just_saved_checkpoint <<- list(checksum = tolower(checksum), global = global, raw = raw, at = Sys.time())
  invisible(NULL)
}

take_saved_checkpoint <- function(checksum) {
  kept <- just_saved_checkpoint
  if (is.null(kept)) return(NULL)
  if (as.numeric(difftime(Sys.time(), kept$at, units = "secs")) > JUST_SAVED_CHECKPOINT_SECONDS) {
    just_saved_checkpoint <<- NULL
    return(NULL)
  }
  if (!is.character(checksum) || length(checksum) != 1L || !identical(tolower(checksum), kept$checksum)) return(NULL)
  just_saved_checkpoint <<- NULL
  list(global = kept$global, raw = kept$raw)
}

live_session_revision_state <- function() {
  list(
    live_revision = live_revision,
    saved_revision = live_saved_revision,
    has_unsaved_changes = !is.null(global_obj) &&
      (is.null(live_saved_revision) || live_revision != live_saved_revision)
  )
}

mark_live_session_changed <- function() {
  live_revision <<- live_revision + 1
  invisible(NULL)
}

restore_active_session <- function(session = NULL) {
  global_obj <<- session$global
  raw_obj <<- session$raw
  live_revision <<- if (is.null(session$live_revision)) 0 else session$live_revision
  live_saved_revision <<- session$saved_revision
  live_saved_parts <<- session$saved_parts
  invisible(NULL)
}

# ── Helper: generate a provenance envelope ────────────────────────
make_provenance <- function(result, script_text, operation = "unknown",
                            packages_used = c("Seurat"), parameters = list()) {
  r_execution_order <<- r_execution_order + 1
  package_versions <- lapply(packages_used, function(name) {
    version <- tryCatch(as.character(utils::packageVersion(name)), error = function(error) NULL)
    list(name = name, version = version)
  })
  list(
    provenance = list(
      id = paste0("prov-", format(Sys.time(), "%Y%m%d%H%M%S"), "-", sample(1000:9999, 1)),
      timestamp = format(Sys.time(), "%Y-%m-%dT%H:%M:%SZ", tz = "UTC"),
      language = "R",
      languageVersion = paste0(R.version$major, ".", R.version$minor),
      packages = packages_used,
      script = script_text,
      parameters = parameters,
      operation = operation,
      execution = list(generation = r_execution_generation, order = r_execution_order,
                       packages = package_versions)
    ),
    result = result,
    live_state = live_session_revision_state()
  )
}

# ── Session Management ──────────────────────────────────────────────
active_sessions <- new.env(parent = emptyenv())
active_session_clock <- 0
# Test-only records captured inside a job-scoped R request. A synchronous
# Plumber process cannot serve the external diagnostic endpoint while a long
# scientific handler is running, so post-request inspection alone would only
# see normal cleanup rather than the active job state.
test_job_session_observations <- new.env(parent = emptyenv())

session_limit_number <- function(name, default_value) {
  raw <- Sys.getenv(name, unset = "")
  parsed <- suppressWarnings(as.numeric(raw))
  if (length(parsed) != 1 || is.na(parsed) || !is.finite(parsed) || parsed < 1) {
    return(as.numeric(default_value))
  }
  floor(parsed)
}

active_session_limits <- function() {
  list(
    global_count = session_limit_number("R_MAX_ACTIVE_SESSIONS", 8),
    per_user_count = session_limit_number("R_MAX_ACTIVE_SESSIONS_PER_USER", 4),
    global_bytes = session_limit_number("R_MAX_ACTIVE_SESSION_BYTES", 4 * 1024^3),
    per_user_bytes = session_limit_number("R_MAX_ACTIVE_SESSION_BYTES_PER_USER", 2 * 1024^3),
    per_session_bytes = session_limit_number("R_MAX_ACTIVE_SESSION_BYTES_PER_SESSION", 1024^3)
  )
}

validate_internal_state_key <- function(value, allow_missing = FALSE) {
  if (is.null(value) || (is.character(value) && length(value) == 1 && nchar(value) == 0)) {
    if (isTRUE(allow_missing)) return(NULL)
    stop("Invalid internal R state key.")
  }
  if (!is.character(value) || length(value) != 1 || is.na(value) ||
      nchar(value, type = "bytes") > 160 ||
      !grepl("^user-[0-9]+(:obj-[A-Za-z0-9][A-Za-z0-9._-]{0,127})?$", value)) {
    stop("Invalid internal R state key.")
  }
  value
}

active_session_owner <- function(sid) sub(":.*$", "", sid)

active_session_size_bytes <- function(global_value, raw_value) {
  global_size <- if (is.null(global_value)) 0 else as.numeric(object.size(global_value))
  raw_size <- if (is.null(raw_value)) 0 else as.numeric(object.size(raw_value))
  size <- global_size + raw_size
  if (!is.finite(size) || size < 0) stop("Live R session size could not be measured safely.")
  size
}

next_active_session_access <- function() {
  active_session_clock <<- active_session_clock + 1
  active_session_clock
}

session_entry_size <- function(entry) {
  if (is.list(entry) && is.numeric(entry$size_bytes) && length(entry$size_bytes) == 1 &&
      is.finite(entry$size_bytes) && entry$size_bytes >= 0) {
    return(as.numeric(entry$size_bytes))
  }
  active_session_size_bytes(entry$global, entry$raw)
}

session_entry_access <- function(entry) {
  if (is.list(entry) && is.numeric(entry$last_access) && length(entry$last_access) == 1 &&
      is.finite(entry$last_access)) return(as.numeric(entry$last_access))
  0
}

active_session_total_bytes <- function(keys = ls(envir = active_sessions, all.names = TRUE)) {
  if (length(keys) == 0) return(0)
  sum(vapply(keys, function(key) session_entry_size(active_sessions[[key]]), numeric(1)))
}

lru_active_session_key <- function(keys) {
  if (length(keys) == 0) return(NULL)
  access <- vapply(keys, function(key) session_entry_access(active_sessions[[key]]), numeric(1))
  keys[order(access, keys)][1]
}

store_active_session <- function(sid, global_value, raw_value) {
  sid <- validate_internal_state_key(sid)
  # Never retain empty attacker-selected keys. A key begins consuming cache
  # capacity only after it holds an actual live analysis object.
  if (is.null(global_value) && is.null(raw_value)) {
    if (exists(sid, envir = active_sessions, inherits = FALSE)) {
      rm(list = sid, envir = active_sessions)
    }
    return(invisible(FALSE))
  }

  limits <- active_session_limits()
  owner <- active_session_owner(sid)
  size_bytes <- active_session_size_bytes(global_value, raw_value)
  if (size_bytes > limits$per_session_bytes || size_bytes > limits$per_user_bytes ||
      size_bytes > limits$global_bytes) {
    # Raised before anything is replaced, so callers can report a definite
    # rejection instead of an unknown outcome.
    stop(structure(
      class = c("live_session_capacity_error", "error", "condition"),
      list(message = "Live R session exceeds configured memory capacity.", call = NULL)
    ))
  }

  # Plan every eviction against a snapshot before mutating the environment. An
  # oversized replacement or failed admission must leave the prior live object
  # and every would-be eviction victim exactly intact.
  remaining_keys <- setdiff(ls(envir = active_sessions, all.names = TRUE), sid)
  victims <- character()
  owner_keys <- remaining_keys[vapply(
    remaining_keys,
    function(key) identical(active_session_owner(key), owner),
    logical(1)
  )]
  while (length(owner_keys) + 1 > limits$per_user_count ||
         active_session_total_bytes(owner_keys) + size_bytes > limits$per_user_bytes) {
    victim <- lru_active_session_key(owner_keys)
    if (is.null(victim)) {
      stop("Live R session exceeds configured per-user capacity.")
    }
    victims <- c(victims, victim)
    remaining_keys <- setdiff(remaining_keys, victim)
    owner_keys <- setdiff(owner_keys, victim)
  }

  while (length(remaining_keys) + 1 > limits$global_count ||
         active_session_total_bytes(remaining_keys) + size_bytes > limits$global_bytes) {
    victim <- lru_active_session_key(remaining_keys)
    if (is.null(victim)) {
      stop("Live R session exceeds configured global capacity.")
    }
    victims <- c(victims, victim)
    remaining_keys <- setdiff(remaining_keys, victim)
  }

  replacement <- list(
    global = global_value,
    raw = raw_value,
    live_revision = live_revision,
    saved_revision = live_saved_revision,
    saved_parts = live_saved_parts,
    owner = owner,
    size_bytes = size_bytes,
    last_access = next_active_session_access(),
    last_used_at = as.numeric(Sys.time())
  )
  impacted <- unique(c(sid, victims))
  prior <- lapply(impacted, function(key) {
    if (exists(key, envir = active_sessions, inherits = FALSE)) active_sessions[[key]] else NULL
  })
  names(prior) <- impacted
  tryCatch({
    for (victim in unique(victims)) rm(list = victim, envir = active_sessions)
    active_sessions[[sid]] <- replacement
  }, error = function(commit_error) {
    for (key in impacted) {
      if (exists(key, envir = active_sessions, inherits = FALSE)) {
        rm(list = key, envir = active_sessions)
      }
      if (!is.null(prior[[key]])) active_sessions[[key]] <- prior[[key]]
    }
    stop(commit_error)
  })
  invisible(TRUE)
}

load_active_session <- function(sid) {
  sid <- validate_internal_state_key(sid)
  if (!exists(sid, envir = active_sessions, inherits = FALSE)) return(NULL)
  entry <- active_sessions[[sid]]
  entry$last_access <- next_active_session_access()
  entry$last_used_at <- as.numeric(Sys.time())
  entry$size_bytes <- session_entry_size(entry)
  entry$owner <- active_session_owner(sid)
  active_sessions[[sid]] <- entry
  entry
}

# An open analysis nobody has used for a while gives its memory back. Only a
# version with nothing unsaved is released: the app reopens it from its saved
# file when its owner returns. 0 turns this off.
session_idle_minutes <- function() {
  minutes <- suppressWarnings(as.numeric(Sys.getenv("R_SESSION_IDLE_MINUTES", unset = "30")))
  if (length(minutes) != 1 || is.na(minutes) || !is.finite(minutes) || minutes < 0) 30 else minutes
}

release_idle_sessions <- function(now = as.numeric(Sys.time()), idle_minutes = session_idle_minutes()) {
  if (idle_minutes <= 0) return(invisible(character()))
  keys <- ls(envir = active_sessions, all.names = TRUE)
  idle <- keys[vapply(keys, function(key) {
    entry <- active_sessions[[key]]
    grepl(":obj-ao_", key, fixed = TRUE) && is.numeric(entry$last_used_at) &&
      now - entry$last_used_at >= idle_minutes * 60 &&
      !is.null(entry$saved_revision) && identical(as.numeric(entry$live_revision), as.numeric(entry$saved_revision))
  }, logical(1))]
  if (length(idle) == 0) return(invisible(idle))
  rm(list = idle, envir = active_sessions)
  # Between requests these only repeat what active_sessions holds; left alone
  # they would keep the released object alive.
  restore_active_session()
  if ("ggplot2" %in% loadedNamespaces()) ggplot2::set_last_plot(NULL)
  invisible(gc(full = TRUE))
  invisible(idle)
}

# Saving makes a new version, which is then opened from its file. The working
# copy it was saved from holds the same contents under the earlier version's
# key: left there it takes the memory twice, and opening the earlier version
# would show the later one. It is dropped once the new version is open, unless
# it was changed again in between.
saved_working_copies <- new.env(parent = emptyenv())

remember_saved_working_copy <- function(storage_key, sid) {
  if (!is.null(job_scoped_active_session_key(sid))) return(invisible(FALSE))
  known <- ls(envir = saved_working_copies, all.names = TRUE)
  if (length(known) >= 256L) rm(list = known, envir = saved_working_copies)
  saved_working_copies[[storage_key]] <- list(sid = sid, live_revision = live_revision)
  invisible(TRUE)
}

drop_saved_working_copy <- function(storage_key, opened_sid) {
  saved <- saved_working_copies[[storage_key]]
  if (is.null(saved) || identical(saved$sid, opened_sid) ||
      !identical(active_session_owner(saved$sid), active_session_owner(opened_sid))) return(invisible(FALSE))
  rm(list = storage_key, envir = saved_working_copies)
  entry <- active_sessions[[saved$sid]]
  if (is.null(entry) || !identical(as.numeric(entry$live_revision), as.numeric(saved$live_revision))) return(invisible(FALSE))
  rm(list = saved$sid, envir = active_sessions)
  invisible(TRUE)
}

# Normalizing keeps each matrix's layout, so counts and normalized values hold
# two equal copies of where the non-zero entries sit, and the unfiltered counts
# can repeat the filtered ones. A loaded file brings separate copies back;
# point them at one. Values are untouched.
share_equal_matrix_parts <- function(obj, raw = NULL) {
  layers_of <- function(object, assay) {
    value <- tryCatch(object@assays[[assay]], error = function(e) NULL)
    if (inherits(value, "Assay5")) value@layers else NULL
  }
  for (assay in names(obj@assays)) {
    layers <- layers_of(obj, assay)
    for (data_name in grep("^data(\\.|$)", names(layers), value = TRUE)) {
      counts <- layers[[sub("^data", "counts", data_name)]]
      data <- layers[[data_name]]
      if (!inherits(counts, "dgCMatrix") || !inherits(data, "dgCMatrix")) next
      if (identical(counts@i, data@i) && identical(counts@p, data@p)) {
        obj@assays[[assay]]@layers[[data_name]]@i <- counts@i
        obj@assays[[assay]]@layers[[data_name]]@p <- counts@p
      }
    }
    raw_layers <- if (inherits(raw, "Seurat")) layers_of(raw, assay) else NULL
    for (name in intersect(grep("^counts", names(layers), value = TRUE), names(raw_layers))) {
      if (identical(raw_layers[[name]], layers[[name]])) raw@assays[[assay]]@layers[[name]] <- layers[[name]]
    }
  }
  list(global = obj, raw = raw)
}

# Heavy compute hydrates a durable checkpoint under an exact job-scoped key.
# That object may exist only for the lifetime of the following scientific route;
# retaining it after the route returns would let a later user's job share an R
# process containing the prior user's expression state. Canonical interactive
# keys deliberately do not match this shape and remain session-cached.
job_scoped_active_session_key <- function(value) {
  sid <- tryCatch(validate_internal_state_key(value), error = function(error) NULL)
  if (is.null(sid) ||
      !grepl("^user-[0-9]+:obj-ao_([0-9a-f]{24}|[0-9a-f]{64})-job-job_[0-9a-f]{24}$", sid)) {
    return(NULL)
  }
  sid
}

prepare_job_hydration_object <- function(obj, expression_only=FALSE) {
  # Private read-only expression jobs need counts/data, not the PCA scaling
  # workspace. Canonical interactive checkpoint loads never call this helper.
  if(isTRUE(expression_only))for(assay in Assays(obj)) {
    assay_obj<-obj[[assay]]
    if(inherits(assay_obj,'Assay5'))for(layer in Layers(assay_obj,search='^scale.data'))LayerData(assay_obj,layer=layer)<-NULL
    obj[[assay]]<-assay_obj
  }
  obj
}

release_job_scoped_active_session <- function(req, sid) {
  sid <- job_scoped_active_session_key(sid)
  if (is.null(sid)) return(invisible(FALSE))
  # The postroute hook must not re-save the just-released globals.
  req$cairn_session_persist <- FALSE
  if('ggplot2'%in%loadedNamespaces())ggplot2::set_last_plot(NULL)
  restore_active_session()
  if (exists(sid, envir = active_sessions, inherits = FALSE)) {
    rm(list = sid, envir = active_sessions)
  }
  schedule_released_memory_collection()
  invisible(TRUE)
}

# A finished job's analysis can be gigabytes. R frees it only at its next
# collection, which may not come until another job allocates, so the
# container would hold it while idle. Collect once just after the response is
# sent (several releases in a row share one collection).
released_memory_collection_pending <- FALSE
schedule_released_memory_collection <- function(delay_seconds = 1) {
  if (isTRUE(released_memory_collection_pending) || !requireNamespace("later", quietly = TRUE)) {
    return(invisible(FALSE))
  }
  released_memory_collection_pending <<- TRUE
  later::later(function() {
    released_memory_collection_pending <<- FALSE
    invisible(gc(full = TRUE))
  }, delay_seconds)
  invisible(TRUE)
}

record_test_job_session_observation <- function(sid) {
  diagnostics_enabled <- identical(Sys.getenv("ENABLE_R_TEST_DIAGNOSTICS"), "true") &&
    !identical(Sys.getenv("NODE_ENV"), "production")
  sid <- job_scoped_active_session_key(sid)
  if (!diagnostics_enabled || is.null(sid)) return(invisible(FALSE))
  active_keys <- ls(envir = active_sessions, all.names = TRUE)
  test_job_session_observations[[sid]] <<- list(
    observed_at = as.character(Sys.time()),
    has_global_obj = !is.null(global_obj),
    active_session_key_count = as.integer(length(active_keys)),
    own_key_present = sid %in% active_keys,
    foreign_key_count = as.integer(sum(active_keys != sid))
  )
  invisible(TRUE)
}

request_has_valid_api_token <- function(req) {
  expected_token <- Sys.getenv("API_TOKEN")
  provided_token <- req$HTTP_X_API_TOKEN
  is.character(expected_token) && length(expected_token) == 1 && nchar(expected_token) > 0 &&
    is.character(provided_token) && length(provided_token) == 1 &&
    identical(provided_token, expected_token)
}

authenticate_internal_request <- function(req, res) {
  if (!request_has_valid_api_token(req)) {
    res$status <- 403
    return(FALSE)
  }
  req$cairn_authenticated <- TRUE
  TRUE
}
