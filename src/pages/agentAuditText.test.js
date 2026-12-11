import { describe, expect, it } from 'vitest';
import { auditActionText, auditReasonText, groupAuditEvents } from './agentAuditText';

describe('agent audit wording', () => {
  it('says what happened in words, and never hides a code it does not know', () => {
    expect(auditActionText('sandbox-run.admitted')).toBe('ran an R script in a test space');
    expect(auditActionText('refused.workflow.execute-approved')).toBe('was not allowed to run a workflow');
    expect(auditActionText('ledger.decision-recorded')).toBe('recorded a decision in the analysis record');
    expect(auditActionText('thing.new-code')).toBe('thing new code');
    expect(auditReasonText('SOME_OTHER_REASON')).toBe('some other reason');
  });

  it('joins neighbouring entries that say the same thing', () => {
    const entry = (id, action) => ({ id, action, decision: 'allowed', actor: { kind: 'human', userId: 1 } });
    const groups = groupAuditEvents([entry('a', 'workflow.approved'), entry('b', 'workflow.approved'), entry('c', 'study.created'), entry('d', 'workflow.approved')]);
    expect(groups.map(g => [g.event.id, g.count])).toEqual([['a', 2], ['c', 1], ['d', 1]]);
  });
});
