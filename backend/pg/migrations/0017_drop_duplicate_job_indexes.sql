-- Two job indexes repeat the leading column of another index:
--   idx_jobs_status  -> idx_jobs_claimable (status, priority, created_at)
--   idx_jobs_project -> idx_jobs_project_status (project_id, status)
-- Lease renewals change an indexed column, so every renewal updated both of
-- them for nothing. Lookups by status or project use the wider index instead.
DROP INDEX IF EXISTS idx_jobs_status;
DROP INDEX IF EXISTS idx_jobs_project;
