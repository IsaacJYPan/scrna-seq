-- The R installation approved workflows use when the operator has not named one
-- with CAIRN_WORKFLOW_RUNTIME_FILE: what the server's own R last reported. One
-- row, shared by the web service and the worker so both describe the same R.
CREATE TABLE IF NOT EXISTS workflow_runtime_default (
  singleton   BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
  profile     JSONB NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
