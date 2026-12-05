-- 'pairwise' compares numerator with denominator; 'overall' tests every
-- condition in condition_ids_json at once (denominator is the reference).
ALTER TABLE condition_contrasts
  ADD COLUMN IF NOT EXISTS test_kind TEXT NOT NULL DEFAULT 'pairwise';
ALTER TABLE condition_contrasts
  ADD COLUMN IF NOT EXISTS condition_ids_json TEXT NOT NULL DEFAULT '[]';
