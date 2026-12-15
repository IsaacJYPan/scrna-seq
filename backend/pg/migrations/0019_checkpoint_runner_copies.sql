-- Saved versions copied from the computer that wrote them to another of the
-- same person's connected computers. A job on that computer reads its own copy.
CREATE TABLE IF NOT EXISTS checkpoint_runner_copies (
  artifact_id text NOT NULL REFERENCES job_artifacts(id) ON DELETE CASCADE,
  runner_id text NOT NULL REFERENCES compute_runners(id) ON DELETE CASCADE,
  size_bytes bigint,
  checksum_sha256 text,
  copied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (artifact_id, runner_id)
);
CREATE INDEX IF NOT EXISTS checkpoint_runner_copies_runner_idx ON checkpoint_runner_copies (runner_id);

ALTER TABLE compute_runner_tasks DROP CONSTRAINT IF EXISTS compute_runner_tasks_kind_check;
ALTER TABLE compute_runner_tasks ADD CONSTRAINT compute_runner_tasks_kind_check
  CHECK (kind IN ('r.http', 'storage.inspect', 'storage.remove', 'storage.read', 'storage.readRange', 'storage.upload', 'storage.fetch', 'sandbox.run', 'imports.list', 'imports.copy'));

-- The computer's owner let their own R console code run there without write
-- confinement (cairn-runner allow-unconfined-r), reported on each request.
ALTER TABLE compute_runners ADD COLUMN IF NOT EXISTS allows_unconfined_r boolean NOT NULL DEFAULT false;
