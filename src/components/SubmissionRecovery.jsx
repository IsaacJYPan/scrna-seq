import React, { useState } from 'react';
import useSubmissionRecovery from '../executions/useSubmissionRecovery';
import { checkSubmissionReceipt, forgetSubmission, selectRecoveredRun } from '../executions/submissionRecovery';

export function SubmissionRecoveryNotice({ userId, projectId, onOpen }) {
  const recovery = useSubmissionRecovery(userId, { initialize: true });
  const records = recovery.records.filter(record => record.projectId === projectId);
  if (!records.length) return null;
  const unresolved = records.filter(record => record.state !== 'accepted' || !record.confirmed).length;
  if (!unresolved) return null;
  return <section aria-label="Submission recovery" className="shrink-0 border-b border-border bg-surface px-4 py-2 text-xs text-text">
    <p>{recovery.checking ? 'Checking saved submissions…' : `${unresolved} saved submission${unresolved === 1 ? '' : 's'} need a receipt check before more work is submitted.`}</p>
    <button type="button" className="mt-1 font-bold underline" onClick={onOpen}>Open recovered runs</button>
  </section>;
}

export default function SubmissionRecovery({ projectId, userId }) {
  const recovery = useSubmissionRecovery(userId);
  const [checking, setChecking] = useState(null);
  // Submissions that were ever in doubt while this page was open. Ordinary
  // accepted submissions are already listed as runs, so they are not repeated.
  const [inDoubt, setInDoubt] = useState(() => new Set());
  const unresolved = record => record.state !== 'accepted' || !record.confirmed;
  const records = recovery.records.filter(record => record.projectId === projectId);
  const doubtful = records.filter(unresolved).map(record => record.requestId).filter(id => !inDoubt.has(id));
  React.useEffect(() => {
    if (doubtful.length) setInDoubt(current => new Set([...current, ...doubtful]));
  }, [doubtful.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = records.filter(record => unresolved(record) || inDoubt.has(record.requestId));
  if (!shown.length) return null;
  const check = async record => {
    setChecking(record.requestId);
    try { await checkSubmissionReceipt(record.requestId); } finally { setChecking(null); }
  };
  const pending = shown.some(unresolved);
  return <section aria-label="Saved submissions" className="rounded-xl border border-border bg-surface/50 p-5 space-y-3">
    <h3 className="text-lg font-semibold">{pending ? 'Submissions to check' : 'Checked submissions'}</h3>
    {pending && <p className="text-sm text-textMuted">The server may not have received these. Check each one before submitting the same work again.</p>}
    {recovery.error && <p role="alert" className="text-sm text-danger">{recovery.error}</p>}
    <ul className="space-y-3">{[...shown].reverse().map(record => <li key={record.requestId}><section aria-label={`Submission ${record.requestId}`} className="rounded border border-border p-3 space-y-2">
      <p className="text-sm font-medium">{record.kind === 'workflow' ? 'Recipe step' : 'Analysis run'} · {unresolved(record) ? 'Not confirmed' : 'Accepted'}</p>
      {record.state === 'missing' && <p className="text-xs text-textMuted">No matching receipt was found. Work may still be running: check the runs for this dataset before submitting again.</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn btn-secondary text-xs" disabled={recovery.connection.blocked || !!checking || recovery.checking} onClick={() => void check(record)}>Check receipt</button>
        {!unresolved(record) && <button type="button" className="btn btn-secondary text-xs" disabled={recovery.connection.blocked} onClick={() => selectRecoveredRun(projectId, record.jobId, { requestId: record.requestId })}>Open exact run</button>}
        {unresolved(record) && <button type="button" className="text-xs underline" disabled={!!checking || recovery.checking} onClick={() => {
          if (window.confirm('Forget this unconfirmed request? Work may already be running on the server. Inspect existing runs first. Forgetting this identifier allows a new submission and could create duplicate work; nothing is resubmitted automatically.')) forgetSubmission(record.requestId);
        }}>Forget unconfirmed request</button>}
      </div>
    </section></li>)}</ul>
  </section>;
}
