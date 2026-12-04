-- Jobs for the Slurm target are submitted from the app server over SSH, so
-- they never belong to a compute runner's queue.
CREATE OR REPLACE FUNCTION assign_job_compute_runner() RETURNS trigger AS $$
BEGIN
  IF NEW.runner_id IS NULL AND NEW.owner_user_id IS NOT NULL
     AND COALESCE(NEW.execution_target, 'local') <> 'slurm' THEN
    SELECT r.id INTO NEW.runner_id
      FROM users u JOIN compute_runners r ON r.id = u.default_runner_id AND r.revoked_at IS NULL
     WHERE u.id = NEW.owner_user_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

UPDATE jobs SET runner_id = NULL
 WHERE execution_target = 'slurm' AND runner_id IS NOT NULL AND status IN ('queued', 'running');
