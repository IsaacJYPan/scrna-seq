-- A connected computer keeps a random key beside the files it stores. When it
-- is connected again by the same person, the key shows it is the same computer,
-- so it gets its earlier record back and the saved versions and input files it
-- holds can be opened again. Only a hash of the key is kept here.
ALTER TABLE compute_runners ADD COLUMN IF NOT EXISTS computer_key_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS compute_runners_computer_key_idx
  ON compute_runners (owner_user_id, computer_key_hash) WHERE computer_key_hash IS NOT NULL;
ALTER TABLE compute_runner_pairings ADD COLUMN IF NOT EXISTS computer_key_hash TEXT;
