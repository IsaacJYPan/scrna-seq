-- Runners copy small result files back to the app server (storage.upload) and
-- run approved methods in a fresh R process (sandbox.run).
ALTER TABLE compute_runner_tasks DROP CONSTRAINT IF EXISTS compute_runner_tasks_kind_check;
ALTER TABLE compute_runner_tasks ADD CONSTRAINT compute_runner_tasks_kind_check
  CHECK (kind IN ('r.http', 'storage.inspect', 'storage.remove', 'storage.read', 'storage.upload', 'sandbox.run'));
