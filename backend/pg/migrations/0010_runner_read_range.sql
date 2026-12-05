-- A runner returns a bounded slice of a file it keeps (storage.readRange), so
-- the server can check a Visium ZIP added from that computer without copying it.
ALTER TABLE compute_runner_tasks DROP CONSTRAINT IF EXISTS compute_runner_tasks_kind_check;
ALTER TABLE compute_runner_tasks ADD CONSTRAINT compute_runner_tasks_kind_check
  CHECK (kind IN ('r.http', 'storage.inspect', 'storage.remove', 'storage.read', 'storage.readRange', 'storage.upload', 'sandbox.run', 'imports.list', 'imports.copy'));
