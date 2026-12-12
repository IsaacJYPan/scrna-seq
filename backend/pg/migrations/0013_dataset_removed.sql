-- An uploaded file that an analysis, study or sample refers to cannot be
-- deleted without breaking that record. Removing it only takes it out of the
-- lists of files to analyse; the record and the file stay.
ALTER TABLE datasets
  ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ;
