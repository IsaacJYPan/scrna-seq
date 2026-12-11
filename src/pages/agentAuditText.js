// The audit log stores short codes (for example "sandbox-run.admitted"). This
// turns them into what a person would say happened. Unknown codes are shown as
// words rather than hidden, so nothing is missing from the log.
const ACTIONS = {
  'delegation.created': 'gave an agent access',
  'delegation.revoked': "took an agent's access away",
  'credential.issued': 'created an access key',
  'credential.revoked': 'turned off an access key',
  'workflow.approved': 'approved a workflow',
  'workflow.approval-revoked': 'withdrew approval of a workflow',
  'study.created': 'set up a study',
  'study.closed': 'closed a study',
  'plan.created': 'planned a run',
  'run.admitted': 'started a workflow run',
  'run.cancel-requested': 'canceled a workflow run',
  'result.accepted': 'accepted a result',
  'sandbox.created': 'set up a test space',
  'sandbox.closed': 'closed a test space',
  'sandbox-run.admitted': 'ran an R script in a test space',
  'sandbox-run.cancel-requested': 'canceled an R script',
  'sandbox-run.promoted': 'kept a draft R result as a branch',
  'sandbox-run.discarded': 'discarded a draft R result',
  'proposal.created': 'made a suggestion',
  'proposal.noted': 'noted a suggestion for later',
  'proposal.declined': 'declined a suggestion',
  'notebook-note.written': 'wrote a note',
  'analysis.queried': 'asked a question about a saved analysis',
  'figure.bundle-read': 'read a saved figure',
  'report.created': 'started a report',
  'report.section-written': 'wrote a report section',
  'report.review-approved': 'approved a report section',
  'report.review-changes-requested': 'asked for changes to a report section',
  'report.review-comment': 'commented on a report section',
  'report.finalized': 'finalized a report',
  'report.finalized-with-ledger-gaps': 'finalized a report that still has unchecked items',
};

const CAPABILITIES = {
  'metadata.read': 'read project information',
  'results.read': 'read results',
  'results.inspect': 'look inside results',
  'proposal.create': 'make a suggestion',
  'workflow.plan': 'plan a run',
  'workflow.execute-approved': 'run a workflow',
  'run.cancel-own': 'cancel a run',
  'development.execute-candidate': 'run its own R code',
  'report.write': 'write in a report',
};

const REASONS = {
  OPEN_DEVELOPMENT_MODE: 'automatically, because this installation is in open development mode',
  WORKFLOW_RUNTIME_REQUIRED: 'the R setup for approved workflows is not fixed on this server yet',
  BUDGET_EXCEEDED: 'its limit was reached',
  SCOPE_DENIED: 'it was not given that permission, or works in another project',
};

const words = code => String(code || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').toLowerCase().trim();

export function auditActionText(action) {
  const code = String(action || '');
  if (ACTIONS[code]) return ACTIONS[code];
  const blocked = code.match(/^(denied|refused)[.:](.+)$/);
  if (blocked) return `was not allowed to ${CAPABILITIES[blocked[2]] || words(blocked[2])}`;
  const ledger = code.match(/^ledger\.(.+)-recorded$/);
  if (ledger) {
    const kind = words(ledger[1]);
    return `recorded ${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind} in the analysis record`;
  }
  return words(code) || 'did something this page cannot name';
}

export function auditReasonText(reasonCode) {
  return reasonCode ? REASONS[reasonCode] || words(reasonCode) : '';
}

// Neighbouring entries that say the same thing become one line with a count.
export function groupAuditEvents(events) {
  const groups = [];
  for (const event of events) {
    const key = [event.actor.kind, event.actor.principalId || event.actor.userId, event.action, event.decision, event.reasonCode || ''].join('|');
    const last = groups[groups.length - 1];
    if (last?.key === key) last.count += 1;
    else groups.push({ key, event, count: 1 });
  }
  return groups;
}
