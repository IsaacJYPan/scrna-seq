'use strict';

// The analysis ledger (shared/analysisLedger.mjs): an agent's decisions,
// cluster labels, findings, issues and checklist answers, each citing the
// run outputs that support it, and the audit a reviewer reads first.
//
// Entries are append-only. Every evidence reference is checked against the
// agent's own runs when the entry is written: a sandbox run must have
// finished with outputs and list the cited file (whose SHA-256 is recorded),
// and a workflow run must belong to the agent and have produced its result.
// A value cited from a CSV/TSV output with a row/column locator is compared
// with the file, and a mismatch is refused.
// The audit is computed from the stored entries on every read, so it always
// reflects the latest labels, closed issues and checklist answers.

const crypto = require('crypto');
const { READ_ROLES, MANAGE_ROLES, codedError } = require('../policy/agentCapabilities');
const { recordAutomationEvent } = require('../automation/automationAudit');
const {
  LEDGER_SCHEMA, normalizeLedgerEntry, auditLedger, renderAuditMarkdown, LedgerValidationError, checkCitedValue, parseSignals,
} = require('../../shared/analysisLedger.mjs');

const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;
const MAX_ENTRIES_PER_DELEGATION = 2000;
const MAX_SIGNAL_TABLE_BYTES = 20 * 1024 * 1024;
const ENTRY_KINDS = ['decision', 'annotation', 'finding', 'issue', 'check'];

function requireHuman(actor) {
  if (actor?.kind !== 'human') throw codedError('HUMAN_ACTOR_REQUIRED', 'This operation requires a signed-in person.', 403);
}

function sha(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function publicEntry(row) {
  return {
    id: row.id,
    ...row.entry_json,
    agent: { principalId: row.agent_principal_id, displayName: row.agent_display_name || null },
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

const ENTRY_SELECT = `
  SELECT e.*, ap.display_name AS agent_display_name
    FROM agent_ledger_entries e
    JOIN agent_principals ap ON ap.id = e.agent_principal_id`;

function createAgentLedgerService({ db, withTransaction, sandboxes, admission, provider }) {
  // Resolves every reference to a run the agent owns and records what was
  // cited (file checksum, script checksum), so the reviewer sees exactly the
  // bytes the agent read.
  let inspection = null;
  const runTables = () => {
    if (!inspection) inspection = require('../automation/inspection').createRunInspection({ db, admission });
    return inspection;
  };
  async function verifyEvidence(actor, evidence) {
    const verified = [];
    for (const ref of evidence) {
      if (ref.sandboxRunId) {
        const run = sandboxes ? await sandboxes.getRunForAgent(actor, ref.sandboxRunId).catch(() => null) : null;
        if (!run) throw codedError('EVIDENCE_NOT_FOUND', `Sandbox run ${ref.sandboxRunId} not found.`, 404);
        if (run.state !== 'draft_ready') throw codedError('EVIDENCE_NOT_READY', `Sandbox run ${run.id} has no outputs (${run.state}).`, 409);
        const listed = (run.files || []).find((entry) => entry.name === ref.file);
        if (!listed) throw codedError('EVIDENCE_NOT_FOUND', `Run ${run.id} has no output named ${ref.file}.`, 404);
        const out = { ...ref, checksumSha256: listed.checksumSha256, scriptSha256: run.scriptSha256 };
        if (ref.value && /\.(csv|tsv)$/i.test(ref.file)) {
          const table = sandboxes.tableForLedger
            ? await sandboxes.tableForLedger(actor, run.id, ref.file).catch(() => null) : null;
          const check = table ? checkCitedValue(table.content.toString('utf8'), ref) : { status: 'unchecked' };
          if (check.status === 'mismatched') {
            const error = codedError('EVIDENCE_VALUE_MISMATCH',
              `${ref.file} at "${ref.locator}" does not hold ${ref.value}: ${check.reason}.`, 409);
            error.details = { file: ref.file, locator: ref.locator, value: ref.value, found: check.found ?? null };
            throw error;
          }
          out.valueCheck = check.status;
        }
        verified.push(out);
      } else if (ref.runId && ref.runId.startsWith('job_')) {
        // A run a person made in this project; its saved summary is what the agent read.
        const { rows } = await db.query(
          'SELECT id, job_type, status FROM jobs WHERE id = $1 AND project_id = $2',
          [ref.runId, actor.delegation.projectId]);
        if (!rows[0]) throw codedError('EVIDENCE_NOT_FOUND', `Run ${ref.runId} not found.`, 404);
        if (rows[0].status !== 'completed') throw codedError('EVIDENCE_NOT_READY', `Run ${ref.runId} has no result (${rows[0].status}).`, 409);
        verified.push({ ...ref, origin: 'project-history', jobType: rows[0].job_type });
      } else if (ref.runId) {
        const run = admission ? await admission.getRunForAgent(actor, ref.runId).catch(() => null) : null;
        if (!run) throw codedError('EVIDENCE_NOT_FOUND', `Run ${ref.runId} not found.`, 404);
        if (run.state !== 'candidate_ready') throw codedError('EVIDENCE_NOT_READY', `Run ${run.id} has no result (${run.state}).`, 409);
        const out = { ...ref, releaseKey: run.release?.key || null };
        // A value quoted from one of the run's tables is checked against it.
        if (ref.value && ref.file && ref.locator) {
          const table = await runTables().tableForLedger(actor, run.id, ref.file).catch(() => null);
          const check = table ? checkCitedValue(table.content.toString('utf8'), { ...ref, file: 'table.csv' }) : { status: 'unchecked' };
          if (check.status === 'mismatched') {
            const error = codedError('EVIDENCE_VALUE_MISMATCH',
              `${ref.file} at "${ref.locator}" does not hold ${ref.value}: ${check.reason}.`, 409);
            error.details = { file: ref.file, locator: ref.locator, value: ref.value, found: check.found ?? null };
            throw error;
          }
          out.valueCheck = check.status;
        }
        verified.push(out);
      } else {
        throw codedError('EVIDENCE_RUN_REQUIRED', 'Each evidence entry names the sandboxRunId or runId whose output it cites.', 400);
      }
    }
    return verified;
  }

  async function entriesForAgent(runner, actor) {
    const { rows } = await runner.query(
      `${ENTRY_SELECT} WHERE e.project_id = $1 AND e.delegation_id = $2 ORDER BY e.created_at, e.id`,
      [actor.delegation.projectId, actor.delegation.id]);
    return rows.map(publicEntry);
  }

  async function recordForAgent(actor, body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw codedError('INVALID_INPUT', 'A JSON object is required.', 400);
    if (!REQUEST_ID.test(String(body.requestId))) {
      throw codedError('INVALID_REQUEST_ID', 'requestId must be 8-80 letters, digits, "-" or "_".', 400);
    }
    const { requestId, ...input } = body;
    return withTransaction(async (client) => {
      // Serializes this delegation's ledger so replay, the cap and refersTo
      // checks cannot race a concurrent write.
      await client.query('SELECT id FROM agent_delegations WHERE id = $1 FOR UPDATE', [actor.delegation.id]);
      const known = await entriesForAgent(client, actor);
      let entry;
      try {
        entry = normalizeLedgerEntry(input, { known: new Set(known.map((e) => e.id)) });
      } catch (error) {
        if (error instanceof LedgerValidationError) {
          const coded = codedError(error.code, error.message, 400);
          coded.details = { field: error.field };
          throw coded;
        }
        throw error;
      }
      const requestSha256 = sha(entry);
      const { rows: prior } = await client.query(
        `${ENTRY_SELECT} WHERE e.delegation_id = $1 AND e.request_id = $2`, [actor.delegation.id, requestId]);
      if (prior[0]) {
        if (prior[0].request_sha256 !== requestSha256) {
          throw codedError('IDEMPOTENCY_CONFLICT', 'This requestId was already used for a different ledger entry.', 409);
        }
        return { entry: publicEntry(prior[0]), replayed: true };
      }
      if (known.length >= MAX_ENTRIES_PER_DELEGATION) {
        throw codedError('QUOTA_EXCEEDED', `This delegation already wrote ${MAX_ENTRIES_PER_DELEGATION} ledger entries.`, 409);
      }
      entry.evidence = await verifyEvidence(actor, entry.evidence);
      const id = `led_${crypto.randomBytes(12).toString('hex')}`;
      await client.query(
        `INSERT INTO agent_ledger_entries (id, project_id, delegation_id, agent_principal_id, sponsor_user_id,
           request_id, request_sha256, entry_kind, analysis_tab, refers_to, entry_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, actor.delegation.projectId, actor.delegation.id, actor.principalId, actor.sponsorUserId,
          requestId, requestSha256, entry.kind, entry.tab, entry.refersTo || null, JSON.stringify(entry)]);
      await recordAutomationEvent(client, {
        projectId: actor.delegation.projectId, actor, action: `ledger.${entry.kind}-recorded`, decision: 'allowed',
        targetType: 'ledger_entry', targetId: id, requestId,
      });
      const { rows } = await client.query(`${ENTRY_SELECT} WHERE e.id = $1`, [id]);
      return { entry: publicEntry(rows[0]), replayed: false };
    });
  }

  function kindFilter(kind) {
    if (kind === undefined) return undefined;
    if (!ENTRY_KINDS.includes(kind)) throw codedError('INVALID_INPUT', `kind must be one of: ${ENTRY_KINDS.join(', ')}.`, 400);
    return kind;
  }

  async function readForAgent(actor, { kind, since } = {}) {
    const filter = kindFilter(kind);
    let after = null;
    if (since !== undefined) {
      after = Date.parse(since);
      if (!Number.isFinite(after)) throw codedError('INVALID_INPUT', 'since must be an ISO date and time.', 400);
    }
    const entries = (await entriesForAgent(db, actor))
      .filter((e) => (!filter || e.kind === filter) && (after === null || Date.parse(e.createdAt) > after));
    return { schema: LEDGER_SCHEMA, entries };
  }

  // The agent's own audit, optionally checked against a report's text, so it
  // can close the gaps before asking for review.
  async function runsOf(projectId, delegationId) {
    return sandboxes?.finishedRunsOfDelegation ? sandboxes.finishedRunsOfDelegation(projectId, delegationId) : undefined;
  }

  // Signals tables of the delegation's runs: sandbox outputs named
  // *signals.csv, and the `signals` output of trusted methods it ran.
  async function signalsOf(projectId, delegationId) {
    const signals = [];
    if (sandboxes?.signalTablesOfDelegation) {
      for (const table of await sandboxes.signalTablesOfDelegation(projectId, delegationId)) {
        signals.push(...parseSignals(table.text, { source: `${table.runId}:${table.file}` }));
      }
    }
    if (provider) {
      const { rows } = await db.query(
        `SELECT ar.id AS run_id, ja.storage_uri, ja.checksum_sha256, ja.size_bytes
           FROM agent_runs ar JOIN job_artifacts ja ON ja.job_id = ar.job_id
          WHERE ar.project_id = $1 AND ar.delegation_id = $2 AND ja.artifact_type = 'trusted_method_output'
            AND ja.status = 'available' AND (ja.metadata_json::jsonb ->> 'port') = 'signals'
            AND ja.size_bytes <= $3
          ORDER BY ar.created_at DESC LIMIT 50`, [String(projectId), delegationId, MAX_SIGNAL_TABLE_BYTES]);
      for (const row of rows) {
        try {
          const file = await provider.openVerifiedRead(row.storage_uri, { checksumSha256: row.checksum_sha256, sizeBytes: Number(row.size_bytes) });
          try { signals.push(...parseSignals(await file.handle.readFile({ encoding: 'utf8' }), { source: row.run_id })); } finally { await file.handle.close(); }
        } catch { /* an unreadable table is skipped; the audit still runs */ }
      }
    }
    return signals.length ? signals : undefined;
  }

  // With a report, gaps that only concern entries recorded before the report
  // and not cited by it are earlier work: they are counted, not listed, so the
  // agent sees what this report still needs. `full` returns everything.
  // `since` (a report's creation time, or the start of the agent's session)
  // separates earlier work from the current pass: review and info gaps that
  // concern only entries and runs from before it, and that the report does not
  // cite, are counted in earlierWork instead of listed. Blockers always stay.
  async function auditForAgent(actor, { reportText, reportCreatedAt, since: sinceArg, detail = 'summary' } = {}) {
    const runs = await runsOf(actor.delegation.projectId, actor.delegation.id);
    const signals = await signalsOf(actor.delegation.projectId, actor.delegation.id);
    const entries = await entriesForAgent(db, actor);
    const sinceValue = reportCreatedAt || sinceArg || null;
    const since = sinceValue ? new Date(sinceValue).getTime() : NaN;
    const runCreated = new Map((runs || []).map((run) => [run.id, new Date(run.createdAt).getTime()]));
    // Signals from earlier runs are earlier work too.
    const currentSignals = Number.isFinite(since) && signals
      ? signals.filter((signal) => {
        const runId = String(signal.source || '').split(':')[0];
        return !runCreated.has(runId) || runCreated.get(runId) >= since;
      })
      : signals;
    const audit = auditLedger(entries, { reportText, runs, signals: detail === 'full' ? signals : currentSignals });
    if (detail === 'full') return audit;
    let { gaps } = audit;
    let earlierWork = null;
    const recordedAt = new Map(entries.map((entry) => [entry.id, new Date(entry.createdAt).getTime()]));
    if (Number.isFinite(since)) {
      const cited = new Set(typeof reportText === 'string'
        ? [...reportText.matchAll(/\[(?:F|A|D|I|C|N|P):([A-Za-z0-9_-]{1,80})\]/g)].map((m) => m[1]) : []);
      // A run stays current while a current or report-cited entry uses it.
      const usedRuns = new Set(entries
        .filter((entry) => recordedAt.get(entry.id) >= since || cited.has(entry.id))
        .flatMap((entry) => (entry.evidence || []).map((ref) => ref.sandboxRunId || ref.runId)).filter(Boolean));
      const before = (id) => {
        const at = recordedAt.has(id) ? recordedAt.get(id) : runCreated.get(id);
        return at !== undefined && at < since && !cited.has(id) && !usedRuns.has(id);
      };
      const earlier = (gap) => gap.severity !== 'blocker' && gap.entryIds.length > 0 && gap.entryIds.every(before);
      // A run gap lists every uncited run; keep it, but only for current runs.
      const current = [];
      const old = [];
      for (const gap of gaps) {
        if (earlier(gap)) { old.push(gap); continue; }
        if (gap.severity !== 'blocker' && /^RUN_NOT_/.test(gap.code) && gap.entryIds.some(before)) {
          const fresh = gap.entryIds.filter((id) => !before(id));
          old.push({ ...gap, entryIds: gap.entryIds.filter(before) });
          const names = fresh.slice(0, 10).map((id) => (runs || []).find((run) => run.id === id)?.title || id).join('; ');
          current.push({ ...gap, entryIds: fresh,
            message: `${fresh.length} finished run(s) from this pass ${gap.code === 'RUN_NOT_IN_LEDGER' ? 'are not cited by any ledger entry' : 'have no interpretation entry'}: ${names}${fresh.length > 10 ? '; …' : ''}` });
          continue;
        }
        current.push(gap);
      }
      gaps = current;
      if (old.length) {
        earlierWork = {
          since: new Date(since).toISOString(),
          review: old.filter((gap) => gap.severity === 'review').length,
          info: old.filter((gap) => gap.severity === 'info').length,
          note: reportCreatedAt
            ? 'Gaps about entries and runs from before this report that it does not cite. Add ?detail=full to list them.'
            : 'Gaps about entries and runs from earlier sessions. Omit since (allSessions: true in the MCP tool) to list them.',
        };
      }
    }
    const counts = { blocker: 0, review: 0, info: 0 };
    for (const gap of gaps) counts[gap.severity] += 1;
    return {
      schema: audit.schema, counts, gaps, earlierWork,
      checklist: audit.checklist.map((item) => {
        const at = item.entryId ? recordedAt.get(item.entryId) : undefined;
        const recorded = item.entryId ? entries.find((entry) => entry.id === item.entryId)?.createdAt || null : null;
        return { ...item, recordedAt: recorded,
          ...(Number.isFinite(since) && at !== undefined && at < since ? { earlierSession: true } : {}) };
      }),
      citations: audit.citations, uncitedRuns: audit.uncitedRuns, signalCoverage: audit.signalCoverage,
      entryCounts: { findings: audit.findings.length, labels: audit.labels.length, decisions: audit.decisions.length,
        interpretations: audit.interpretations.length, predictions: audit.predictions.length },
      detail: 'Summary view; get_ledger lists the entries. Add ?detail=full for the full audit.',
    };
  }

  // People: the sponsor sees their agents' ledgers; owners and admins see
  // every agent's in the project. One ledger per delegation.
  async function humanEntries(actor, projectId) {
    requireHuman(actor);
    const membership = await db.requireProjectRole(actor.userId, projectId, READ_ROLES);
    const all = MANAGE_ROLES.includes(membership.role);
    const { rows } = await db.query(
      `${ENTRY_SELECT} WHERE e.project_id = $1 AND ($2::boolean OR e.sponsor_user_id = $3)
        ORDER BY e.created_at, e.id LIMIT 20000`, [String(projectId), all, actor.userId]);
    return rows;
  }

  async function ledgersForHuman(actor, projectId) {
    const rows = await humanEntries(actor, projectId);
    const byDelegation = new Map();
    for (const row of rows) {
      if (!byDelegation.has(row.delegation_id)) {
        byDelegation.set(row.delegation_id, {
          delegationId: row.delegation_id,
          agent: { principalId: row.agent_principal_id, displayName: row.agent_display_name || null },
          entries: [],
        });
      }
      byDelegation.get(row.delegation_id).entries.push(publicEntry(row));
    }
    return {
      schema: `${LEDGER_SCHEMA}.project`,
      ledgers: await Promise.all([...byDelegation.values()].map(async (ledger) => ({
        ...ledger, audit: auditLedger(ledger.entries, {
          runs: await runsOf(projectId, ledger.delegationId), signals: await signalsOf(projectId, ledger.delegationId),
        }),
      }))),
    };
  }

  // The audit appended to a report's export: the ledger of the delegation
  // that wrote the report, cross-checked against the report's text.
  async function auditForReport(runner, { projectId, delegationId, reportText }) {
    const { rows } = await runner.query(
      `${ENTRY_SELECT} WHERE e.project_id = $1 AND e.delegation_id = $2 ORDER BY e.created_at, e.id`,
      [String(projectId), delegationId]);
    if (!rows.length) return null;
    const audit = auditLedger(rows.map(publicEntry), {
      reportText, runs: await runsOf(projectId, delegationId), signals: await signalsOf(projectId, delegationId),
    });
    return { audit, markdown: renderAuditMarkdown(audit) };
  }

  return { recordForAgent, readForAgent, auditForAgent, ledgersForHuman, auditForReport };
}

module.exports = { createAgentLedgerService, MAX_ENTRIES_PER_DELEGATION };
