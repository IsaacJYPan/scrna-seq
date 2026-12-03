-- An approval can be carried to a newer release of the same workflow when a
-- server update leaves the method unchanged (backend/workflowTrust/catalog.js).
-- carried_from_approval_id names the approval it came from; origin_approval_id
-- names the person's original decision, shared by the whole chain, so studies
-- follow their approval and revoking any link revokes all of them.
ALTER TABLE workflow_approvals ADD COLUMN IF NOT EXISTS carried_from_approval_id TEXT REFERENCES workflow_approvals(id);
ALTER TABLE workflow_approvals ADD COLUMN IF NOT EXISTS origin_approval_id TEXT REFERENCES workflow_approvals(id);
UPDATE workflow_approvals SET origin_approval_id = id WHERE origin_approval_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_workflow_approvals_origin
  ON workflow_approvals(project_id, origin_approval_id) WHERE revoked_at IS NULL;
