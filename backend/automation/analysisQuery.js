'use strict';

// Read-only questions an agent asks of a saved analysis: cell counts by any
// metadata column, a column's distribution, group composition per sample, and
// gene expression by group (optionally per sample). Each query runs the
// explore.summarize.v1 aggregate recipes on the saved checkpoint as a job owned
// by the sponsor. Nothing is written back to the analysis; the answer is a
// bounded aggregate summary (no per-cell values).

const crypto = require('crypto');
const { codedError } = require('../codedError');
const { validateExploratoryAnalysisParams } = require('../exploratoryAnalysis');
const { recordAutomationEvent } = require('./automationAudit');

const QUERY_RECIPES = Object.freeze(['overview', 'metadata_distribution', 'group_composition', 'feature_by_group', 'spatial_neighbourhood', 'resolution_sweep']);
const QUERY_ID = /^aq_[0-9a-f]{24}$/;
const MAX_OUTSTANDING_QUERIES = 3;
// Agent clients give up on a request after about 30 seconds.
const DEFAULT_WAIT_SECONDS = 20;
const MAX_WAIT_SECONDS = 25;
const TERMINAL = new Set(['completed', 'failed', 'canceled']);

const HINTS = {
  overview: 'Cell count, gene count, QC distributions and cells per cluster. Lists the metadata columns you can group by.',
  metadata_distribution: 'Counts per value of one metadata column (or a histogram for a numeric column).',
  group_composition: 'Fraction of each group (groupBy) within each value of metadataField. For cell types per sample: metadataField=sample_id, groupBy=cell_type.',
  spatial_neighbourhood: 'Spatial results only: for each pair of groups (groupBy), a z-score of how often their spots neighbour each other compared with shuffled labels (positive: they border each other), plus the genes ranked highest by Moran\'s I.',
  resolution_sweep: 'Clusters a copy of the data at several resolutions (default 0.2-1.6; dims = PCs, default 15) and reports cluster sizes per resolution and which clusters split or reshuffle between neighbouring resolutions. With groupBy (e.g. cell_type), also shows how each label is spread over the clusters at every resolution. Nothing is saved.',
  feature_by_group: 'Average expression and percent of cells detecting each gene per group; with splitBy, per group and per sample.',
};

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function createAnalysisQuery({ db }) {
  function requireLabels(actor) {
    if (actor.delegation.disclosureProfile !== 'labels') {
      throw codedError('DISCLOSURE_DENIED', 'Querying analyses requires the labels disclosure profile.', 403);
    }
  }

  async function resultFor(row) {
    const job = (await db.query('SELECT status, error_json FROM jobs WHERE id = $1', [row.job_id])).rows[0] || {};
    const state = job.status || 'unknown';
    const out = {
      queryId: row.id, analysisObjectId: row.analysis_object_id, parameters: row.parameters_json, state,
    };
    if (state === 'completed') {
      const { rows } = await db.query(
        `SELECT metadata_json FROM job_artifacts WHERE job_id = $1 AND artifact_type = 'exploration_summary'
          ORDER BY created_at DESC LIMIT 1`, [row.job_id]);
      let metadata = {};
      try { metadata = JSON.parse(rows[0]?.metadata_json || '{}'); } catch { metadata = {}; }
      out.result = metadata.summary || null;
    } else if (state === 'failed' || state === 'canceled') {
      let detail = null;
      try { detail = JSON.parse(job.error_json || 'null'); } catch { detail = null; }
      out.failure = {
        code: detail?.code || null,
        message: detail?.message || 'The query did not finish.',
      };
    } else {
      out.next = `Still ${state}; call get_query with this queryId.`;
    }
    return out;
  }

  async function waitFor(row, waitSeconds) {
    const deadline = Date.now() + waitSeconds * 1000;
    for (;;) {
      const { rows } = await db.query('SELECT status FROM jobs WHERE id = $1', [row.job_id]);
      if (TERMINAL.has(rows[0]?.status) || Date.now() >= deadline) return resultFor(row);
      await sleep(1000);
    }
  }

  async function ask(actor, objectId, body = {}) {
    requireLabels(actor);
    const allowed = ['recipe', 'features', 'groupBy', 'splitBy', 'metadataField', 'maxGroups', 'histogramBins', 'resolutions', 'dims', 'waitSeconds'];
    const unknown = Object.keys(body || {}).filter((key) => !allowed.includes(key));
    if (unknown.length) throw codedError('INVALID_INPUT', `Unknown field: ${unknown[0]}. Allowed: ${allowed.join(', ')}.`, 400);
    const recipe = body.recipe === undefined ? 'overview' : String(body.recipe);
    if (!QUERY_RECIPES.includes(recipe)) {
      throw codedError('INVALID_INPUT', `recipe must be one of: ${QUERY_RECIPES.join(', ')}.`, 400);
    }
    const { waitSeconds: rawWait, ...rest } = body;
    let params;
    try {
      params = validateExploratoryAnalysisParams({ ...rest, recipe }).params;
    } catch (error) {
      throw codedError('INVALID_INPUT', error.message, 400);
    }
    const waitSeconds = rawWait === undefined ? DEFAULT_WAIT_SECONDS : Number(rawWait);
    if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > MAX_WAIT_SECONDS) {
      throw codedError('INVALID_INPUT', `waitSeconds must be an integer from 0 to ${MAX_WAIT_SECONDS}.`, 400);
    }
    const projectId = actor.delegation.projectId;
    const { rows: objects } = await db.query(
      'SELECT id, owner_user_id FROM analysis_objects WHERE id = $1 AND project_id = $2', [String(objectId), projectId]);
    if (!objects[0]) throw codedError('NOT_FOUND', 'Analysis not found in this project.', 404);
    if (Number(objects[0].owner_user_id) !== Number(actor.sponsorUserId)) {
      throw codedError('SCOPE_DENIED', "Only the sponsor's own saved analyses can be queried.", 403);
    }
    const checkpoint = await db.resolveCheckpointArtifact(objects[0].id, projectId).catch(() => null);
    if (!checkpoint) throw codedError('INPUT_CHANGED', 'This analysis has no saved version to query.', 409);
    const { rows: [counts] } = await db.query(
      `SELECT COUNT(*)::int AS outstanding FROM agent_queries q JOIN jobs j ON j.id = q.job_id
        WHERE q.delegation_id = $1 AND j.status NOT IN ('completed', 'failed', 'canceled')`, [actor.delegation.id]);
    if (counts.outstanding >= MAX_OUTSTANDING_QUERIES) {
      const error = codedError('BUDGET_EXCEEDED', `At most ${MAX_OUTSTANDING_QUERIES} queries may run at once; wait for one with get_query.`, 429);
      error.details = { budget: 'queries' };
      throw error;
    }
    const job = await db.createProjectJob(actor.sponsorUserId, projectId, {
      jobType: 'explore.summarize.v1', analysisObjectId: objects[0].id, parameters: params,
    });
    const id = `aq_${crypto.randomBytes(12).toString('hex')}`;
    const { rows } = await db.query(
      `INSERT INTO agent_queries (id, project_id, delegation_id, sponsor_user_id, analysis_object_id, job_id, parameters_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [id, projectId, actor.delegation.id, actor.sponsorUserId, objects[0].id, job.id, JSON.stringify(params)]);
    await recordAutomationEvent(db, {
      projectId, actor, action: 'analysis.queried', decision: 'allowed', targetType: 'analysis_object', targetId: objects[0].id,
    });
    return waitFor(rows[0], waitSeconds);
  }

  async function get(actor, queryId, { waitSeconds = 0 } = {}) {
    requireLabels(actor);
    if (!QUERY_ID.test(String(queryId))) throw codedError('NOT_FOUND', 'Query not found.', 404);
    const { rows } = await db.query('SELECT * FROM agent_queries WHERE id = $1 AND delegation_id = $2', [queryId, actor.delegation.id]);
    if (!rows[0]) throw codedError('NOT_FOUND', 'Query not found.', 404);
    const wait = Number.isInteger(waitSeconds) && waitSeconds >= 0 ? Math.min(waitSeconds, MAX_WAIT_SECONDS) : 0;
    return waitFor(rows[0], wait);
  }

  return { ask, get };
}

module.exports = { createAnalysisQuery, QUERY_RECIPES, HINTS };
