import React, { useEffect, useRef, useState } from 'react';
import { Wifi } from 'lucide-react';
import DetailsPopover from './DetailsPopover';
import ServerReadiness from './ServerReadiness';
import useExecutionTarget from '../runtime/useExecutionTarget';
import useComputeRunner from '../runtime/useComputeRunner';
import { readinessVerdict } from '../runtime/runtimeReadiness';

// The R console and agent R scripts, in plain words.
const R_STATUS = {
  ready: 'R console: available',
  'not-configured': 'R console: turned off on this server',
  unreachable: 'R console: not reachable right now',
  incompatible: 'R console: needs an R update on this server',
  'access-required': 'R console: ask a project admin for access',
  'access-revoked': 'R console: your access was removed',
  'demo-disabled': 'R console: not part of the guided demo',
};

export default function ExecutionTargetIndicator({ deploymentPolicy = {}, projectId, projectName = '', onOpenProjects, onOpenCompute, userId, pageLabel = '' }) {
  const { target, blocked, error: connectionError } = useExecutionTarget();
  const compute = useComputeRunner(userId);
  // Where analyses run for this user: their connected computer when they have
  // one (or must have one), otherwise the analysis server.
  const runner = compute?.runner || null;
  const runnerRequired = compute?.mode === 'runner' && !runner;
  const computeLabel = runner ? runner.name : runnerRequired ? 'No computer connected' : null;
  const computeAttention = runnerRequired || (runner && !runner.online);
  const [error, setError] = useState('');
  const [readinessOpen, setReadinessOpen] = useState(false);
  const bar = useRef(null);
  // The readiness dialog opens from inside the Connection details popover,
  // which closes first, so focus goes back to that popover's button.
  const closeReadiness = () => {
    setReadinessOpen(false);
    requestAnimationFrame(() => bar.current?.querySelector('summary')?.focus());
  };
  const shell = window.desktopShell;

  const endpoint = target?.endpoint || window.location.origin;
  const runtime = R_STATUS[deploymentPolicy.expertRStatus?.state]
    || (deploymentPolicy.demoMode ? 'R console: not part of the guided demo' : deploymentPolicy.expertREnabled ? 'R console: available' : 'R console: status unknown');
  const disconnected = target?.sshTunnel?.state && target.sshTunnel.state !== 'connected';
  // The readiness check runs R and storage probes, so it only runs when asked.
  // The dot and the details keep the last verdict so a failed check stays
  // visible after the dialog closes.
  const [verdict, setVerdict] = useState(null);
  useEffect(() => { setVerdict(null); }, [projectId, disconnected, runner?.id]);
  const setupAttention = !runner && !runnerRequired && verdict?.ok === false;
  return <><div ref={bar} aria-label="Execution target" className="min-w-0 min-h-9 lg:min-h-12 lg:flex-1 flex items-center justify-between gap-1 sm:gap-3 px-3 text-xs text-text">
    <div className="min-w-0 flex-1">
      {pageLabel
        ? <span className="block truncate text-sm font-semibold">{pageLabel}</span>
        : onOpenProjects
        ? <button type="button" onClick={onOpenProjects} title={projectName ? `${projectName}. Switch project` : "Switch project"} className="flex min-w-0 max-w-full overflow-hidden rounded px-1 -mx-1 text-left text-sm font-semibold hover:bg-black/5 dark:hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><span className="min-w-0 truncate">{projectName || 'Select a project'}</span></button>
        : <span className="block truncate text-sm font-semibold" title={projectName || undefined}>{projectName || 'No project selected'}</span>}
    </div>
    <div className="min-w-0 max-w-[45%] text-right">
      {/* A status, not a control: the dot keeps it from reading as a link
          beside the Connection details button. */}
      <span className="flex items-center justify-end gap-1.5 truncate text-textMuted">
        <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${disconnected || error || connectionError || blocked || computeAttention || setupAttention ? 'bg-amber-500' : !runner && !runnerRequired && !computeLabel && !verdict ? 'bg-textMuted/50' : 'bg-success'}`} />
        {computeLabel && onOpenCompute
          ? <button type="button" onClick={onOpenCompute} title="Compute settings" className="truncate rounded px-1 -mx-1 hover:bg-black/5 hover:text-text dark:hover:bg-white/5">{computeLabel}{runner && !runner.online ? ' · offline' : ''}</button>
          : <span className="truncate" title={verdict?.text}>{computeLabel ? `${computeLabel}${runner && !runner.online ? ' · offline' : ''}` : (target?.name || 'Analysis server')}{setupAttention ? ' · needs attention' : ''}</span>}
      </span>
      {target?.sshTunnel && <span role="status" className={`block truncate ${disconnected ? 'text-amber-800 dark:text-amber-200' : 'text-textMuted'}`}>
        {disconnected ? 'SSH tunnel disconnected' : 'SSH tunnel connected'}
      </span>}
      {(error || connectionError) && <span role="status" className="block truncate" title={error || connectionError}>Connection needs attention</span>}
    </div>
    <DetailsPopover label={<><span className="sr-only xl:not-sr-only">Connection details</span><Wifi size={16} className="xl:hidden" aria-hidden="true" /></>} className="shrink-0" summaryClassName="inline-flex min-h-8 cursor-pointer list-none select-none items-center rounded px-2 text-xs font-medium text-textMuted hover:bg-black/5 hover:text-text dark:hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      {verdict && !runner && !runnerRequired && <p role="status" className={`mb-3 font-medium ${verdict.ok ? 'text-success' : verdict.ok === false ? 'text-amber-800 dark:text-amber-200' : 'text-textMuted'}`}>{verdict.text}</p>}
      <p className="font-medium break-words">Server: {target?.name || endpoint}</p>
      {target && <p className="mt-1 break-all text-textMuted">{endpoint}</p>}
      <p className="mt-3 font-medium">{runtime}</p>
      {runner
        ? <p className="mt-3">Analyses run on your computer <span className="font-medium">{runner.name}</span> ({runner.online ? 'online' : 'offline: start the runner on it to continue'}). This server keeps your projects and results.</p>
        : runnerRequired
          ? <p className="mt-3">This server does not run analyses itself. Connect a computer on the Compute page to run them.</p>
          : <p className="mt-3">Analyses run on this server. Your browser shows their results and figures.</p>}
      {computeLabel && onOpenCompute && <button type="button" data-close-popover className="btn btn-secondary mt-3" onClick={onOpenCompute}>{runnerRequired ? 'Connect a computer' : 'Compute settings'}</button>}
      {disconnected && <p className="mt-3 text-amber-800 dark:text-amber-200">SSH tunnel disconnected. Reconnect through server settings.</p>}
      {blocked && <p role="status" className="mt-3 text-amber-800 dark:text-amber-200">New server work is blocked until this connection is restored. Existing work is not rerun automatically; reconnect to inspect its retained status.</p>}
      {(error || connectionError) && <p role="alert" className="mt-3">{error || connectionError}</p>}
      {userId && <button type="button" data-close-popover className="btn btn-secondary mt-3" onClick={() => setReadinessOpen(true)}>Check server readiness</button>}
      {typeof shell?.openTargetSettings === 'function' && <button type="button" className="btn btn-secondary mt-3" onClick={() => {
      setError('');
      shell.openTargetSettings().catch(() => setError('Server settings could not be opened. Try the desktop connection menu.'));
      }}>Change server</button>}
    </DetailsPopover>
  </div>{readinessOpen && <ServerReadiness projectId={projectId} userId={userId} target={target} onClose={closeReadiness} onReport={report => setVerdict(readinessVerdict(report))} />}</>;
}
