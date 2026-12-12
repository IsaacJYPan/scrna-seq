'use strict';

// Bounded read projections for agent credentials (docs/spec.md 13.2). These
// queries are written against the delegation's project directly; they never
// pass the sponsor's user id into a legacy service. The disclosure profile
// decides whether human-authored labels (names, filenames, descriptions) are
// visible. Storage coordinates, parameters, logs, and errors are never exposed.

const MAX_LIST = 100;

function boundedLimit(value, fallback = 50) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) return fallback;
  return Math.min(MAX_LIST, n);
}

function truncate(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function createAutomationReadModels({ db }) {
  async function projectSummary(actor) {
    const { rows } = await db.query(
      `SELECT p.id, p.name, p.description, p.created_at,
              (SELECT COUNT(*)::int FROM datasets d WHERE d.project_id = p.id AND d.removed_at IS NULL) AS dataset_count,
              (SELECT COUNT(*)::int FROM jobs j WHERE j.project_id = p.id AND j.status = 'completed') AS completed_run_count
         FROM projects p WHERE p.id = $1`,
      [actor.delegation.projectId]
    );
    const row = rows[0];
    if (!row) return null;
    const labels = actor.delegation.disclosureProfile === 'labels';
    return {
      schema: 'cairn.automation.project.v1',
      id: row.id,
      ...(labels ? { name: truncate(row.name, 200), description: truncate(row.description, 2000) } : {}),
      datasetCount: row.dataset_count,
      completedRunCount: row.completed_run_count,
      createdAt: row.created_at,
      approvedWorkflows: { available: true, reason: 'Execution requires a current project approval, pinned runtime and open study.' },
    };
  }

  async function listDatasets(actor, { limit } = {}) {
    const bounded = boundedLimit(limit);
    const { rows } = await db.query(
      `SELECT id, original_filename, file_type, file_size_bytes, sha256, upload_status, validation_status,
              created_at, updated_at
         FROM datasets WHERE project_id = $1 AND removed_at IS NULL
        ORDER BY created_at DESC, id DESC LIMIT $2`,
      [actor.delegation.projectId, bounded + 1]
    );
    const labels = actor.delegation.disclosureProfile === 'labels';
    return {
      schema: 'cairn.automation.datasets.v1',
      truncated: rows.length > bounded,
      datasets: rows.slice(0, bounded).map((row) => ({
        id: row.id,
        ...(labels ? { originalFilename: truncate(row.original_filename, 255) } : {}),
        fileType: row.file_type,
        fileSizeBytes: row.file_size_bytes == null ? null : Number(row.file_size_bytes),
        sha256: row.sha256 || null,
        uploadStatus: row.upload_status,
        validationStatus: row.validation_status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    };
  }

  // Project history, newest first. analysisObjectId keeps the runs that read
  // or produced that analysis object. Each run names its method (trusted
  // method key, or the agent script's title) and, when an agent made it, the
  // run_/sbr_ id it was submitted as.
  async function listRuns(actor, { limit, analysisObjectId } = {}) {
    const bounded = boundedLimit(limit);
    const labels = actor.delegation.disclosureProfile === 'labels';
    const params = [actor.delegation.projectId, bounded + 1];
    let filter = '';
    if (analysisObjectId !== undefined) {
      params.push(String(analysisObjectId));
      filter = 'AND (j.analysis_object_id = $3 OR j.result_analysis_object_id = $3)';
    }
    const { rows } = await db.query(
      `SELECT j.id, j.job_type, j.status, j.dataset_id, j.analysis_object_id, j.result_analysis_object_id,
              j.created_at, j.started_at, j.completed_at, j.canceled_at,
              j.parameters_json::jsonb ->> 'method' AS method_key,
              j.parameters_json::jsonb ->> 'methodVersion' AS method_version,
              ar.id AS agent_run_id, sr.id AS sandbox_run_id, sr.title AS sandbox_title,
              ia.display_name AS input_name, ra.display_name AS result_name
         FROM jobs j
         LEFT JOIN agent_runs ar ON ar.job_id = j.id
         LEFT JOIN agent_sandbox_runs sr ON sr.job_id = j.id
         LEFT JOIN analysis_objects ia ON ia.id = j.analysis_object_id
         LEFT JOIN analysis_objects ra ON ra.id = j.result_analysis_object_id
        WHERE j.project_id = $1 AND j.status IN ('completed', 'failed', 'canceled') ${filter}
        ORDER BY j.created_at DESC, j.id DESC LIMIT $2`,
      params
    );
    return {
      schema: 'cairn.automation.runs.v1',
      truncated: rows.length > bounded,
      ...(analysisObjectId !== undefined ? { analysisObjectId: String(analysisObjectId) } : {}),
      // Runs listed here were submitted outside the delegated path, or are
      // the jobs behind an agent's runs (madeAs names the agent's run id), so
      // an agent cannot present a person's run as its own.
      runs: rows.slice(0, bounded).map((row) => ({
        id: row.id,
        origin: row.agent_run_id || row.sandbox_run_id ? 'agent' : 'project-history',
        ...(row.agent_run_id || row.sandbox_run_id ? { madeAs: row.agent_run_id || row.sandbox_run_id } : {}),
        jobType: row.job_type,
        ...(row.method_key ? { method: row.method_key, methodVersion: row.method_version || null } : {}),
        ...(labels && row.sandbox_title ? { title: truncate(row.sandbox_title, 200) } : {}),
        status: row.status,
        datasetId: row.dataset_id,
        analysisObjectId: row.analysis_object_id,
        ...(labels && row.input_name ? { analysisName: truncate(row.input_name, 200) } : {}),
        resultAnalysisObjectId: row.result_analysis_object_id,
        ...(labels && row.result_name ? { resultName: truncate(row.result_name, 200) } : {}),
        createdAt: row.created_at,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        canceledAt: row.canceled_at,
      })),
    };
  }

  return { projectSummary, listDatasets, listRuns };
}

module.exports = { createAutomationReadModels };
