-- Input files a runner imported from a folder on its own computer stay on that
-- computer (stored_on_runner_id), like the saved versions its jobs write. The
-- runner lists files in folders its owner shared (imports.list) and copies one
-- into its storage (imports.copy).
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS stored_on_runner_id TEXT REFERENCES compute_runners(id) ON DELETE SET NULL;
ALTER TABLE compute_runner_tasks DROP CONSTRAINT IF EXISTS compute_runner_tasks_kind_check;
ALTER TABLE compute_runner_tasks ADD CONSTRAINT compute_runner_tasks_kind_check
  CHECK (kind IN ('r.http', 'storage.inspect', 'storage.remove', 'storage.read', 'storage.upload', 'sandbox.run', 'imports.list', 'imports.copy'));
