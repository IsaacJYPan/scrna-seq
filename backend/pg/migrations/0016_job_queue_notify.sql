-- Wake job workers when there is something to claim, instead of having every
-- worker query the jobs table every second. A queued job, or a running one
-- that finished (which can free a per-user or per-type slot), sends a payload-free
-- notification. Workers still check on a slow timer, so a missed notification
-- only delays a job, and delayed retries and expired leases are still found.
CREATE OR REPLACE FUNCTION cairn_notify_job_queue() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'queued' OR (TG_OP = 'UPDATE' AND OLD.status = 'running' AND NEW.status <> 'running') THEN
    PERFORM pg_notify('cairn_job_queue', '');
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS jobs_notify_queue ON jobs;
CREATE TRIGGER jobs_notify_queue
  AFTER INSERT OR UPDATE OF status ON jobs
  FOR EACH ROW EXECUTE FUNCTION cairn_notify_job_queue();
