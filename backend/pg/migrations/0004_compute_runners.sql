-- Compute runners: R execution on a machine the user provides (their own
-- computer or a server they control). The app server keeps accounts, projects,
-- job state and small results; a paired runner long-polls for tasks and runs
-- them against its local R service.
CREATE TABLE IF NOT EXISTS compute_runners (
  id              TEXT PRIMARY KEY,
  owner_user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  token_hash      TEXT NOT NULL UNIQUE,
  -- Shared with the runner's R service; verifies its signed completion receipts.
  r_api_token     TEXT NOT NULL,
  platform        TEXT,
  agent_version   TEXT,
  r_version       TEXT,
  last_seen_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS compute_runners_owner_idx ON compute_runners (owner_user_id) WHERE revoked_at IS NULL;

-- Device-code pairing: the runner shows a short code, the signed-in user
-- approves it in the app, and the runner collects its credentials once.
CREATE TABLE IF NOT EXISTS compute_runner_pairings (
  device_code_hash TEXT PRIMARY KEY,
  user_code        TEXT NOT NULL UNIQUE,
  requested_name   TEXT,
  platform         TEXT,
  approved_by      BIGINT REFERENCES users(id) ON DELETE CASCADE,
  runner_id        TEXT REFERENCES compute_runners(id) ON DELETE CASCADE,
  pending_secret   TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ NOT NULL,
  collected_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS compute_runner_tasks (
  id            TEXT PRIMARY KEY,
  runner_id     TEXT NOT NULL REFERENCES compute_runners(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('r.http', 'storage.inspect', 'storage.remove', 'storage.read')),
  payload_json  JSONB NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'delivered', 'done', 'failed', 'expired')),
  result_json   JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at  TIMESTAMPTZ,
  completed_at  TIMESTAMPTZ,
  deadline_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_runner_tasks_queue_idx
  ON compute_runner_tasks (runner_id, created_at) WHERE status = 'queued';

ALTER TABLE users ADD COLUMN IF NOT EXISTS default_runner_id TEXT REFERENCES compute_runners(id) ON DELETE SET NULL;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS runner_id TEXT REFERENCES compute_runners(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS jobs_runner_queue_idx ON jobs (runner_id, status) WHERE runner_id IS NOT NULL;

-- A job runs on its creator's selected runner. Assigning it here covers every
-- path that creates jobs without each having to know about runners.
CREATE OR REPLACE FUNCTION assign_job_compute_runner() RETURNS trigger AS $$
BEGIN
  IF NEW.runner_id IS NULL AND NEW.owner_user_id IS NOT NULL THEN
    SELECT r.id INTO NEW.runner_id
      FROM users u JOIN compute_runners r ON r.id = u.default_runner_id AND r.revoked_at IS NULL
     WHERE u.id = NEW.owner_user_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS jobs_assign_compute_runner ON jobs;
CREATE TRIGGER jobs_assign_compute_runner BEFORE INSERT ON jobs
  FOR EACH ROW EXECUTE FUNCTION assign_job_compute_runner();
