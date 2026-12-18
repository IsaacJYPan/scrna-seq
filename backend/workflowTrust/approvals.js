'use strict';

// Human approval of exact workflow releases per project (docs/spec.md 8.1).
// Approval state lives only here, on the server; a package or client cannot
// mark itself approved.

const crypto = require('crypto');
const { openDevelopment } = require('../openDevelopment');
const { READ_ROLES, MANAGE_ROLES, codedError } = require('../policy/agentCapabilities');
const { recordAutomationEvent } = require('../automation/automationAudit');
const { currentReleases, syncReleaseCatalog, describeMethodChanges, canonicalJson } = require('./catalog');

const CARRIED_NOTE = 'Carried forward: a server update left this method unchanged.';

function requireHuman(actor) {
  if (actor?.kind !== 'human') throw codedError('HUMAN_ACTOR_REQUIRED', 'This operation requires a signed-in person.', 403);
}

function publicRelease(release, approval = null, previous = null) {
  return {
    id: release.id,
    key: release.key,
    version: release.version,
    title: release.title,
    jobType: release.jobType,
    digest: release.digest,
    handler: release.definition.handler,
    parameterSchema: release.definition.parameterSchema,
    resources: release.definition.resources,
    inputs: release.definition.inputs,
    outputs: release.definition.outputs,
    // Metrics a study may rank trials by; inferential ones are listed but not selectable.
    selectableMetrics: release.definition.selectableMetrics || [],
    readableSource: release.readableSource || null,
    // Library methods: upstream source, citation, declared deviations, metrics.
    method: release.definition.method || null,
    approval: approval ? {
      id: approval.id,
      approvedByUserId: Number(approval.approved_by_user_id),
      approvedAt: approval.created_at,
      note: approval.note,
      // Re-issued automatically on this release because a server update left
      // the method unchanged; names the approval it came from.
      // Set when the server carried it (approved_by is the original approver),
      // or when a person re-approved an update that studies could follow.
      carriedForward: approval.carried_from_approval_id ? {
        automatic: approval.note === CARRIED_NOTE,
        fromApprovalId: approval.carried_from_approval_id,
        fromDigest: approval.carried_from_digest || null,
        originallyApprovedAt: approval.origin_created_at || null,
      } : null,
    } : null,
    // This release replaced an older one of the same workflow that the project
    // had approved: the approval does not carry over, but a reviewer can see
    // it was approved before.
    previousApproval: !approval && previous ? {
      version: previous.version,
      digest: previous.release_digest,
      approvedAt: previous.created_at,
      // What differs from the approved release, so a reviewer can check just that.
      changes: describeMethodChanges(previous.definition_json, release.definition),
    } : null,
  };
}

function createApprovalService({ db, withTransaction }) {
  let syncedDigests = null;

  // Keeps the release table aligned with the running code. Cheap when nothing
  // changed; re-syncs after a schema reset or a code change.
  async function ensureCatalog() {
    const releases = currentReleases();
    const key = releases.map((r) => r.digest).join(',');
    if (syncedDigests === key) {
      const { rows } = await db.query(
        `SELECT COUNT(*)::int AS n FROM workflow_releases WHERE status = 'current' AND digest = ANY($1::text[])`,
        [releases.map((r) => r.digest)]
      );
      if (rows[0].n === releases.length) return releases;
    }
    await syncReleaseCatalog(db, releases);
    syncedDigests = key;
    return releases;
  }

  async function activeApprovals(runner, projectId) {
    const { rows } = await runner.query(
      `SELECT wa.*, prev.release_digest AS carried_from_digest, origin.created_at AS origin_created_at
         FROM workflow_approvals wa JOIN workflow_releases wr ON wr.id = wa.release_id
         LEFT JOIN workflow_approvals prev ON prev.id = wa.carried_from_approval_id
         LEFT JOIN workflow_approvals origin ON origin.id = wa.origin_approval_id
        WHERE wa.project_id = $1 AND wa.revoked_at IS NULL AND wr.status = 'current'`,
      [String(projectId)]
    );
    return new Map(rows.map((row) => [row.release_id, row]));
  }

  async function listForHuman(actor, projectId) {
    requireHuman(actor);
    const membership = await db.requireProjectRole(actor.userId, projectId, READ_ROLES);
    await ensureOpenApprovals(projectId);
    const releases = await ensureCatalog();
    const approvals = await activeApprovals(db, projectId);
    const { rows: earlier } = await db.query(
      `SELECT DISTINCT ON (wr.release_key) wr.release_key, wr.version, wr.definition_json, wa.release_digest, wa.created_at
         FROM workflow_approvals wa JOIN workflow_releases wr ON wr.id = wa.release_id
        WHERE wa.project_id = $1 AND wa.revoked_at IS NULL AND wr.status <> 'current'
        ORDER BY wr.release_key, wa.created_at DESC`,
      [String(projectId)]
    );
    const previous = new Map(earlier.map((row) => [row.release_key, row]));
    return {
      schema: 'cairn.workflow-releases.v1',
      canApprove: MANAGE_ROLES.includes(membership.role),
      releases: releases.map((release) => publicRelease(release, approvals.get(release.id), previous.get(release.key))),
    };
  }

  // Releases an agent may plan against: current and approved in its project.
  async function listApprovedForProject(projectId) {
    await ensureOpenApprovals(projectId);
    const releases = await ensureCatalog();
    const approvals = await activeApprovals(db, projectId);
    return releases.filter((r) => approvals.has(r.id)).map((r) => publicRelease(r, approvals.get(r.id)));
  }

  async function approve(actor, projectId, releaseId, body = {}, { automatic = false } = {}) {
    requireHuman(actor);
    for (const key of Object.keys(body || {})) {
      if (key !== 'note' && key !== 'digest') throw codedError('UNKNOWN_FIELD', `Unknown field: ${key.slice(0, 64)}.`, 400);
    }
    const note = body.note === undefined ? null : String(body.note).slice(0, 2000);
    const releases = await ensureCatalog();
    const release = releases.find((r) => r.id === releaseId);
    if (!release) throw codedError('NOT_FOUND', 'Workflow release not found.', 404);
    // The reviewer approves exactly what they saw.
    if (body.digest !== undefined && body.digest !== release.digest) {
      throw codedError('RELEASE_CHANGED', 'This release changed since it was reviewed. Review it again.', 409);
    }
    return withTransaction(async (client) => {
      await db.requireProjectRole(actor.userId, projectId, MANAGE_ROLES);
      return approveIn(client, actor, projectId, release, note, automatic);
    });
  }

  // Records one approval inside the caller's transaction, after the caller
  // has checked the approver's role.
  async function approveIn(client, actor, projectId, release, note, automatic) {
    const { rows: current } = await client.query(
      `SELECT status FROM workflow_releases WHERE id = $1 FOR SHARE`, [release.id]);
    if (current[0]?.status !== 'current') throw codedError('RELEASE_CHANGED', 'This release is no longer current.', 409);
    const { rows: existing } = await client.query(
      'SELECT * FROM workflow_approvals WHERE project_id = $1 AND release_id = $2 AND revoked_at IS NULL',
      [String(projectId), release.id]
    );
    if (existing[0]) return publicRelease(release, existing[0]);
    const id = `wfa_${crypto.randomBytes(12).toString('hex')}`;
    // Re-approving an updated release continues the earlier decision when
    // the settings and inputs studies were built on are unchanged, so open
    // studies move to it; otherwise they must be recreated.
    const { rows: earlier } = await client.query(
      `SELECT wa.id, wa.origin_approval_id, wr.definition_json FROM workflow_approvals wa
         JOIN workflow_releases wr ON wr.id = wa.release_id
        WHERE wa.project_id = $1 AND wr.release_key = $2 AND wr.id <> $3 AND wa.revoked_at IS NULL
        ORDER BY wa.created_at DESC LIMIT 1`,
      [String(projectId), release.key, release.id]
    );
    const continues = earlier[0] && ['parameterSchema', 'inputs'].every((field) =>
      canonicalJson(earlier[0].definition_json?.[field] ?? null) === canonicalJson(release.definition[field] ?? null));
    const { rows } = await client.query(
      `INSERT INTO workflow_approvals
         (id, project_id, release_id, release_digest, approved_by_user_id, note, carried_from_approval_id, origin_approval_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [id, String(projectId), release.id, release.digest, actor.userId, note,
        continues ? earlier[0].id : null, continues ? earlier[0].origin_approval_id || earlier[0].id : id]
    );
    await recordAutomationEvent(client, {
      projectId, actor, action: 'workflow.approved', decision: 'allowed', targetType: 'workflow_release', targetId: release.id,
      // The audit must not read as if the owner approved each one by hand.
      reasonCode: automatic ? 'OPEN_DEVELOPMENT_MODE' : null,
    });
    return publicRelease(release, rows[0]);
  }

  async function revoke(actor, projectId, approvalId) {
    requireHuman(actor);
    if (!/^wfa_[0-9a-f]{24}$/.test(String(approvalId))) throw codedError('NOT_FOUND', 'Approval not found.', 404);
    return withTransaction(async (client) => {
      await db.requireProjectRole(actor.userId, projectId, MANAGE_ROLES);
      // Revoking an approval also revokes the approvals carried forward from
      // it (and the one it came from): they are one decision.
      const { rows } = await client.query(
        `UPDATE workflow_approvals SET revoked_at = now(), revoked_by_user_id = $3
          WHERE project_id = $2 AND revoked_at IS NULL
            AND COALESCE(origin_approval_id, id) = (
              SELECT COALESCE(origin_approval_id, id) FROM workflow_approvals
               WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL)
          RETURNING *`,
        [approvalId, String(projectId), actor.userId]
      );
      if (!rows.some((row) => row.id === approvalId)) throw codedError('NOT_FOUND', 'Active approval not found.', 404);
      await recordAutomationEvent(client, {
        projectId, actor, action: 'workflow.approval-revoked', decision: 'allowed', targetType: 'workflow_approval', targetId: approvalId,
      });
      return { revoked: true, approvalId };
    });
  }

  // Open development mode: every current release counts as approved. The
  // approval is recorded by a project owner so studies, plans and admission
  // see an ordinary approval row (and carried-forward chains keep working).
  const opening = new Map();
  async function ensureOpenApprovals(projectId) {
    if (!openDevelopment()) return;
    const key = String(projectId);
    if (!opening.has(key)) {
      opening.set(key, (async () => {
        const releases = await ensureCatalog();
        const approved = await activeApprovals(db, key);
        const missing = releases.filter((release) => !approved.has(release.id));
        if (!missing.length) return;
        const { rows } = await db.query(
          `SELECT user_id FROM project_members WHERE project_id = $1 AND role = 'owner'
           UNION ALL SELECT created_by_user_id FROM projects WHERE id = $1 LIMIT 1`, [key]);
        if (!rows[0]) return;
        const owner = { kind: 'human', userId: Number(rows[0].user_id) };
        // One transaction for them all: a new catalog adds a hundred or more.
        await withTransaction(async (client) => {
          await db.requireProjectRole(owner.userId, key, MANAGE_ROLES);
          for (const release of missing) {
            await approveIn(client, owner, key, release, 'Approved automatically in open development mode.', true);
          }
        });
      })().finally(() => opening.delete(key)));
    }
    return opening.get(key);
  }

  // Every current release, marked with whether this project approved it, for
  // agents deciding what verified code exists before writing their own.
  async function listCatalogForProject(projectId) {
    await ensureOpenApprovals(projectId);
    const releases = await ensureCatalog();
    const approvals = await activeApprovals(db, projectId);
    return releases.map((r) => ({ release: r, approved: approvals.has(r.id) }));
  }

  return { ensureCatalog, ensureOpenApprovals, listForHuman, listApprovedForProject, listCatalogForProject, approve, revoke };
}

module.exports = { createApprovalService };
