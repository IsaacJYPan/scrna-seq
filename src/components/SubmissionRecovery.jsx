import React, { useState } from 'react';
import useSubmissionRecovery from '../executions/useSubmissionRecovery';
import { checkSubmissionReceipt, forgetSubmission, isSubmissionInFlight, selectRecoveredRun } from '../executions/submissionRecovery';

export function SubmissionRecoveryNotice({ userId, projectId, onOpen }) {
  const recovery = useSubmissionRecovery(userId, { initialize: true });
  const records = recovery.records.filter(record => record.projectId === projectId);
  if (!records.length) return null;
  const unresolved = records.filter(record => (record.state !== 'accepted' || !record.confirmed) && !isSubmissionInFlight(record.requestId)).length;
  if (!unresolved) return null;
  return <section aria-label="Submission recovery" className="shrink-0 border-b border-border bg-surface px-4 py-2 text-xs text-text">
    <p>{recovery.checking ? 'Checking that the server has your runs…' : `Cairn could not confirm that the server received ${unresolved} run${unresolved === 1 ? '' : 's'} you started. Check before starting more work.`}</p>
    <button type="button" className="mt-1 font-bold underline" onClick={onOpen}>Check these runs</button>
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
    <h3 className="text-lg font-semibold">{pending ? 'Runs to check' : 'Checked runs'}</h3>
    {pending && <p className="text-sm text-textMuted">The server may not have received these. Check each one before starting the same work again.</p>}
    {recovery.error && <p role="alert" className="text-sm text-danger">{recovery.error}</p>}
    <ul className="space-y-3">{[...shown].reverse().map(record => <li key={record.requestId}><section aria-label={`Submission ${record.requestId}`} className="rounded border border-border p-3 space-y-2">
      <p className="text-sm font-medium">{record.kind === 'workflow' ? 'Recipe step' : 'Analysis run'} · {unresolved(record) ? 'Not confirmed' : 'Received by the server'}</p>
      {record.state === 'missing' && <p className="text-xs text-textMuted">The server has no record of this run. Work may still be running: check the runs for this dataset before starting it again.</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn btn-secondary text-xs" disabled={recovery.connection.blocked || !!checking || recovery.checking} onClick={() => void check(record)}>Check again</button>
        {!unresolved(record) && <button type="button" className="btn btn-secondary text-xs" disabled={recovery.connection.blocked} onClick={() => selectRecoveredRun(projectId, record.jobId, { requestId: record.requestId })}>Open run</button>}
        {unresolved(record) && <button type="button" className="text-xs underline" disabled={!!checking || recovery.checking} onClick={() => {
          if (window.confirm('Forget this run? It may already be running on the server, so look at the runs for this dataset first. Forgetting it lets you start the work again, which could create duplicate work. Nothing is started for you.')) forgetSubmission(record.requestId);
        }}>Forget this run</button>}
      </div>
    </section></li>)}</ul>
  </section>;
}
