-- A dataset that holds data or results cannot be deleted without breaking the
-- runs and saved versions that refer to it. Hiding it keeps all of that and
-- only takes it (and the versions made from it) out of the project's lists.
ALTER TABLE analysis_objects
  ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
