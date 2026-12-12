import React from 'react';
import { journalLimit, unresolvedSubmission } from './usePrivateRSession';

export const commandOutcome = (entry) =>
  entry?.interrupted || entry?.result?.interrupted ? 'interrupted' : entry.status;

const requestLabels = {
  start: 'Starting the session',
  execution: 'Running a command',
  publication: 'Saving an output',
  restart: 'Restarting the session',
};

// Only requests whose outcome is still unknown need anything from the researcher.
export function RequestRecovery({
  retainedRequests,
  blocked,
  inspecting,
  controlBusy,
  busy,
  refresh,
  setForgetRequest,
  forgetRequest,
  forget,
}) {
  const waiting = retainedRequests.filter(unresolvedSubmission);
  if (!waiting.length) return null;
  return (
    <section
      aria-label="Waiting for R"
      className="rounded border border-border p-3 space-y-3"
    >
      <h3 className="text-sm font-medium">Waiting for R</h3>
      <p role="status" className="text-xs text-textMuted">
        No answer yet for the step below. Check it before running or saving again.
      </p>
      {waiting.map((record) => (
        <div key={record.requestId} className="flex flex-wrap items-center gap-2 text-xs">
          <span>{requestLabels[record.kind] || 'An R request'}</span>
          <button
            className="btn btn-secondary text-xs"
            disabled={blocked || inspecting || controlBusy}
            onClick={() => refresh({ requestId: record.requestId })}
          >
            Check now
          </button>
          <button
            className="btn btn-secondary text-xs"
            disabled={blocked || busy || controlBusy || inspecting}
            onClick={() => setForgetRequest(record.requestId)}
          >
            Stop waiting
          </button>
        </div>
      ))}
      {forgetRequest && (
        <div className="text-xs space-y-2">
          <p>
            This step may still be running or finish later, so doing it again could run it twice.
          </p>
          <button
            className="btn btn-secondary text-xs"
            disabled={blocked || busy || controlBusy}
            onClick={forget}
          >
            Stop waiting anyway
          </button>
          <button className="btn btn-secondary text-xs ml-2" onClick={() => setForgetRequest(null)}>
            Keep waiting
          </button>
        </div>
      )}
    </section>
  );
}

const memoryLabel = (bytes) => `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB memory`;

export function SessionIdentity({ session }) {
  const idleMinutes = Math.round((session.resources.idleTimeoutSeconds || 0) / 60);
  return (
    <p aria-label="R session" className="text-xs text-textMuted">
      <span className="font-medium text-text">Session {session.status}</span>
      {[
        `R ${session.environment.rVersion}`,
        session.resources.cpuLimit ? `${session.resources.cpuLimit} CPUs` : null,
        session.resources.memoryBytes ? memoryLabel(session.resources.memoryBytes) : null,
        session.target?.serviceLabel || session.target?.label || null,
        idleMinutes ? `stops after ${idleMinutes} idle minutes` : null,
      ].filter(Boolean).map((part) => ` · ${part}`).join('')}
    </p>
  );
}

export function CommandJournal({
  journal,
  openEntry,
  blocked,
  busy,
  inspecting,
  journalCursor,
  controlBusy,
  loadOlder,
}) {
  return (
    <div aria-label="R command journal" className="space-y-2">
      <h3 className="text-sm font-medium">Command history</h3>
      <div className="flex flex-wrap gap-2">
        {journal.map((item) => (
          <button
            className="btn btn-secondary text-xs"
            key={item.id}
            onClick={() => openEntry(item)}
            disabled={blocked || busy || inspecting}
          >
            Command {item.order} · {commandOutcome(item)}
          </button>
        ))}
      </div>
      {journalCursor && (
        <button
          className="btn btn-secondary text-xs"
          disabled={blocked || busy || controlBusy || inspecting}
          onClick={loadOlder}
        >
          Show older commands
        </button>
      )}
      {journal.length >= journalLimit && (
        <p className="text-xs text-textMuted">
          Showing {journalLimit} commands. Refresh to go back to the latest.
        </p>
      )}
    </div>
  );
}

export function PreviousSession({
  previousEvidence,
  blocked,
  busy,
  controlBusy,
  inspectPrevious,
  openEntry,
  inspectSaved,
}) {
  return (
    <section
      aria-label="Previous R session"
      className="rounded border border-border p-3 space-y-2"
    >
      <h3 className="text-sm font-medium">Previous session</h3>
      <button
        className="btn btn-secondary text-xs"
        disabled={blocked || busy || controlBusy}
        onClick={inspectPrevious}
      >
        Show what it ran
      </button>
      {previousEvidence?.journal?.map((item) => (
        <button
          key={item.id}
          className="btn btn-secondary text-xs"
          disabled={blocked || busy || controlBusy}
          onClick={() => openEntry(item, previousEvidence.kernelId)}
        >
          Previous command {item.order} · {commandOutcome(item)}
        </button>
      ))}
      {previousEvidence?.publications?.map((publication) => (
        <div key={publication.id} className="text-xs">
          {publication.name} · {publication.status}
          {publication.version && (
            <button
              className="btn btn-secondary text-xs ml-2"
              disabled={blocked || busy || controlBusy}
              onClick={() => inspectSaved(publication.version)}
            >
              Show {publication.version.name} · v{publication.version.versionNumber || 1}
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
