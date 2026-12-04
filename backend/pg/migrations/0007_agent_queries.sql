-- Read-only queries an agent asks of a saved analysis (backend/automation/
-- analysisQuery.js). Each runs as an explore.summarize.v1 job owned by the
-- sponsor; this row ties it to the delegation that asked, for limits and audit.
CREATE TABLE IF NOT EXISTS agent_queries (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id),
  delegation_id      TEXT NOT NULL REFERENCES agent_delegations(id),
  sponsor_user_id    BIGINT NOT NULL REFERENCES users(id),
  analysis_object_id TEXT NOT NULL REFERENCES analysis_objects(id),
  job_id             TEXT NOT NULL REFERENCES jobs(id),
  parameters_json    JSONB NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_queries_delegation ON agent_queries(delegation_id, created_at DESC);
