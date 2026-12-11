import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Bot, Check, ChevronDown, ChevronRight, Copy, KeyRound, Loader2, Power, RefreshCw,
} from 'lucide-react';
import InfoTip from '../components/InfoTip';
import PageHeader from '../components/PageHeader';
import { publicErrorMessage } from '../publicError';
import AgentWorkflows from './AgentWorkflows';
import AgentSandboxes from './AgentSandboxes';
import AgentReports from './AgentReports';
import ExactDetails from '../components/ExactDetails';
import { PageTabs, TabPanel } from '../components/PageTabs';
import { formatDateTime } from '../dates';
import { auditActionText, auditReasonText, groupAuditEvents } from './agentAuditText';

// Human governance for delegated agents (docs/spec.md phases 0-1). This page
// only displays and changes delegations; every rule is enforced server-side.

const LIFETIMES = [
  { label: '1 day', seconds: 86400 },
  { label: '7 days', seconds: 604800 },
  { label: '30 days', seconds: 2592000 },
];
const NO_API = Object.freeze({});
const CAPABILITY_LABELS = {
  'metadata.read': 'Read project and dataset metadata',
  'results.read': 'Read completed run summaries',
  'results.inspect': 'Inspect result tables, diagnostics and figure previews of its own runs',
  'proposal.create': 'Suggest code or method changes (nothing runs until you accept one)',
  'workflow.plan': 'Plan runs of approved workflows in your studies',
  'workflow.executeApproved': 'Run approved workflows, within the limits set below',
  'run.cancelOwn': 'Cancel its own runs',
  'development.executeCandidate': 'Run its own R code in test spaces you set up (no internet, cannot change your data, results stay drafts)',
  'report.write': 'Draft report sections for review',
};

function errorText(error, fallback) {
  return publicErrorMessage(error?.message || fallback, fallback);
}

function sameSet(a, b) {
  return a.length === b.length && b.length > 0 && b.every(item => a.includes(item));
}

// Why access ended, in words. An ordinary revoke needs no extra explanation.
const REVOKED_BECAUSE = {
  'project-kill-switch': ' when every agent in the project was revoked',
  'sponsor-kill-switch': ' when all your agents were revoked',
  rotated: ' when its key was replaced',
  compromised: ' because its key may have leaked',
};

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : formatDateTime(date);
}

function StatusBadge({ status }) {
  const tone = status === 'active'
    ? 'border-success/30 bg-success/10 text-success'
    : 'border-border bg-surface text-textMuted';
  return <span className={`rounded border px-2 py-0.5 text-xs font-medium ${tone}`}>{status}</span>;
}

// Small amounts read as minutes so a few short runs do not show as "0 of 4".
export const cpuUsed = (seconds) => {
  const s = Number(seconds) || 0;
  if (s > 0 && s < 360) return `${Math.max(1, Math.round(s / 60))} CPU-min`;
  return `${Math.round(s / 360) / 10}`;
};

export default function AgentAccess(props) {
  const projectId = props.currentWs?.selectedProjectId || props.currentWs?.projects?.[0]?.id || null;
  return <AgentAccessProject key={projectId || 'no-project'} {...props} projectId={projectId} />;
}

function AgentAccessProject({ currentWs, userId, projectId, refreshAnalysisObjects, onSelectAnalysisObject, setActiveTab, theme, isActive = true }) {
  const project = currentWs?.projects?.find(p => p.id === projectId) || null;
  const api = window.electronAPI || NO_API;
  const mounted = useRef(true);
  // Set on every mount: StrictMode mounts, unmounts and remounts in development.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const [data, setData] = useState(null);
  const [proposals, setProposals] = useState([]);
  const [audit, setAudit] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  // A failed page load is not a rejected request: nothing below can work
  // until the page loads, so only the reason and Refresh are shown.
  const [loadError, setLoadError] = useState(null);
  const [issued, setIssued] = useState(null);
  const [copied, setCopied] = useState(false);
  const issuedRef = useRef(null);
  const copyRef = useRef(null);
  // A new credential is shown once, above the form that created it. Bring it
  // into view and onto the Copy button, or it can go unnoticed below the fold.
  useEffect(() => {
    if (!issued?.token) return;
    issuedRef.current?.scrollIntoView?.({ block: 'center' });
    copyRef.current?.focus({ preventScroll: true });
  }, [issued?.token]);
  const [section, setSection] = useState('agents');
  const [expanded, setExpanded] = useState(null);
  const [proposalBody, setProposalBody] = useState({});
  const [reviewNote, setReviewNote] = useState('');
  const [form, setForm] = useState({
    agentName: '', clientLabel: '', capabilities: ['metadata.read'], disclosureProfile: 'identifiers',
    lifetimeSeconds: 604800, maxOpenProposals: 10, maxOutstandingRuns: 1, maxCpuHours: 4,
  });

  // Bumped by Refresh so the workflow panel reloads its studies and runs too.
  const [refreshToken, setRefreshToken] = useState(0);
  const load = useCallback(async () => {
    if (!projectId || !api.listAgentDelegations) return;
    setLoading(true);
    setError(null);
    setLoadError(null);
    try {
      const [delegations, proposalList, auditList] = await Promise.all([
        api.listAgentDelegations(projectId),
        api.listAgentProposals(projectId),
        api.listAutomationAudit(projectId),
      ]);
      if (!mounted.current) return;
      setData(delegations);
      setProposals(Array.isArray(proposalList?.proposals) ? proposalList.proposals : []);
      setAudit(Array.isArray(auditList?.events) ? auditList.events : []);
    } catch (err) {
      if (mounted.current) setLoadError(errorText(err, 'The server did not answer.'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [api, projectId]);

  // The page stays mounted while hidden, so read again each time it is opened.
  useEffect(() => { if (isActive) load(); }, [load, isActive]);

  const run = async (key, action) => {
    setBusy(key);
    setError(null);
    try {
      return await action();
    } catch (err) {
      setError(errorText(err, 'The request was rejected.'));
      return null;
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const role = data?.viewerRole || project?.role || null;
  const catalog = (data?.catalog || []).filter(c => c.availability === 'delegable');
  const readOnlyPreset = ['metadata.read', 'results.read'].filter(name => catalog.some(cap => cap.name === name));
  const fullPreset = catalog.filter(cap => !role || (cap.sponsorRoles || []).includes(role)).map(cap => cap.name);
  const canManageProject = role === 'owner' || role === 'admin';

  // Inspecting results shows cluster labels, gene names and figure captions, so it
  // needs the names-and-filenames visibility; choosing it switches that on.
  const toggleCapability = (name) => setForm(f => {
    const adding = !f.capabilities.includes(name);
    return {
      ...f,
      capabilities: adding ? [...f.capabilities, name] : f.capabilities.filter(c => c !== name),
      disclosureProfile: adding && name === 'results.inspect' ? 'labels' : f.disclosureProfile,
    };
  });
  const inspectWithoutLabels = form.capabilities.includes('results.inspect') && form.disclosureProfile !== 'labels';

  const create = async (event) => {
    event.preventDefault();
    const body = {
      agentName: form.agentName,
      capabilities: form.capabilities,
      disclosureProfile: form.disclosureProfile,
      lifetimeSeconds: Number(form.lifetimeSeconds),
      limits: {
        maxOpenProposals: Number(form.maxOpenProposals),
        maxOutstandingRuns: Number(form.maxOutstandingRuns),
        maxReservedCpuSeconds: Math.round(Number(form.maxCpuHours) * 3600),
      },
    };
    if (form.clientLabel.trim()) body.clientLabel = form.clientLabel;
    const result = await run('create', () => api.createAgentDelegation(projectId, body));
    if (result) {
      setIssued({ agentName: result.delegation.agent.displayName, ...result.credential });
      setCopied(false);
      setForm(f => ({ ...f, agentName: '', clientLabel: '' }));
      await load();
    }
  };

  const issueCredential = async (delegation) => {
    const result = await run(`issue:${delegation.id}`, () => api.issueAgentCredential(projectId, delegation.id));
    if (result) {
      setIssued({ agentName: delegation.agent.displayName, ...result.credential });
      setCopied(false);
      await load();
    }
  };

  const mutateAndReload = async (key, action) => {
    if (await run(key, action)) await load();
  };

  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(issued.token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const toggleProposal = async (proposal) => {
    if (expanded === proposal.id) { setExpanded(null); return; }
    setExpanded(proposal.id);
    setReviewNote('');
    if (!proposalBody[proposal.id]) {
      const full = await run(`load:${proposal.id}`, () => api.getAgentProposal(projectId, proposal.id));
      if (full) setProposalBody(b => ({ ...b, [proposal.id]: full.body || '' }));
    }
  };

  if (!projectId) {
    return <div className="p-8 text-sm text-textMuted">Select a project to manage agent access.</div>;
  }

  const delegations = data?.delegations || [];
  return (
    <div className="page-scroll custom-scrollbar">
      <div className="page-column space-y-6">
        <PageHeader title="Agent access" icon={Bot} className="border-b border-border pb-5"
          description={<>Give an AI agent limited access, which you can take back, to <span className="font-bold text-text">{project?.name || 'this project'}</span>.{' '}
            <InfoTip label="What an agent can do here">
              <span className="block">An agent signs in with its own key, never your login. It can only do what you allow here, never more than your own project role, and this is checked on every request.</span>
              <span className="block">Agents can read dataset details, suggest changes that do nothing until you accept them, and run approved workflows inside your studies. If you allow it, they can also run their own R in test spaces you set up; that code is marked as written by AI and its results stay drafts until you review them. They cannot export data, approve workflows, or accept results.</span>
              <span className="block">Run the agent under a separate account or isolated runtime that cannot reach your browser, SSH keys, or password. If an agent can use your own login, its actions cannot be told apart from yours.</span>
            </InfoTip></>}
          actions={<button onClick={() => { setRefreshToken((n) => n + 1); load(); }} disabled={loading || Boolean(busy)} className="btn btn-secondary">
            {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />} Refresh
          </button>} />


        {error && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger">
            <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Request rejected</div>
            <p className="mt-1 text-sm">{error}</p>
          </div>
        )}

        {issued && (
          <div ref={issuedRef} role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
            <div className="flex items-center gap-2 font-bold text-text"><KeyRound size={17} /> Access key for {issued.agentName}</div>
            <p className="mt-1 text-textMuted">Copy it now; it is not shown again. Give it to the agent as <code>CAIRN_AGENT_TOKEN</code>. Expires {formatDate(issued.expiresAt)}.</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <code data-testid="agent-token" className="min-w-0 flex-1 break-all rounded border border-border bg-background px-3 py-2 text-xs text-text">{issued.token}</code>
              <button ref={copyRef} type="button" onClick={copyToken} className="btn btn-secondary text-sm">{copied ? <Check size={16} /> : <Copy size={16} />} {copied ? 'Copied' : 'Copy'}</button>
              <button type="button" onClick={() => setIssued(null)} className="btn btn-secondary text-sm">Done</button>
            </div>
          </div>
        )}

        {loadError && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger">
            <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Agent access could not load</div>
            <p className="mt-1 text-sm">{loadError} Press Refresh to try again.</p>
          </div>
        )}

        {!loadError && <>
        <PageTabs label="Agent access sections" idPrefix="agent-access" selected={section} onSelect={setSection} tabs={[
          { id: 'agents', label: 'Agents', count: delegations.length },
          { id: 'workflows', label: 'Workflows' },
          { id: 'sandboxes', label: 'Agent R workspaces' },
          { id: 'reports', label: 'Reports' },
          { id: 'proposals', label: 'Suggestions', count: proposals.filter(proposal => proposal.reviewState === 'open').length },
          { id: 'activity', label: 'Activity' },
        ]} />
        <TabPanel idPrefix="agent-access" id="agents" selected={section} className="space-y-7">
          {/* Once an agent exists, the people on this page are mostly reviewing
              it, so the long form for another one starts folded. */}
          <details key={delegations.length ? 'has-agents' : 'no-agents'} open={!delegations.length || undefined}
            className="group rounded-lg border border-border bg-surface">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg p-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <span>
              <span className="block text-lg font-bold text-text">Add an agent</span>
              <span className="mt-1 block text-sm text-textMuted">You stay responsible for what it does, and you can take its access away at any time.</span>
            </span>
            <ChevronDown size={18} aria-hidden="true" className="shrink-0 text-textMuted transition-transform group-open:rotate-180" />
          </summary>
          <form onSubmit={create} className="space-y-4 px-5 pb-5" aria-label="Add an agent">
            {!delegations.length && (
              <ol className="list-decimal space-y-1 rounded-lg border border-border bg-background p-3 pl-8 text-sm text-textMuted">
                <li>Name the agent and tick what it may do. Read only is a safe start.</li>
                <li>Press Create agent and key at the bottom. A key appears once; paste it into the agent's settings where it asks for a Cairn key (the setting is named <code>CAIRN_AGENT_TOKEN</code>).</li>
                <li>Watch what it does under Activity and Reports, and take its access away here at any time.</li>
              </ol>
            )}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="space-y-1 text-xs font-bold text-textMuted">Agent name
                <input required maxLength={120} value={form.agentName} onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
                  className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" placeholder="QC assistant" />
              </label>
              <label className="space-y-1 text-xs font-bold text-textMuted">Where it runs (optional note, for example "Claude Code on my laptop")
                <input maxLength={120} value={form.clientLabel} onChange={e => setForm(f => ({ ...f, clientLabel: e.target.value }))}
                  className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
              </label>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-xs font-bold text-textMuted">What it may do</legend>
              <div className="flex flex-wrap gap-2 pb-1">
                {[
                  { label: 'Read only', capabilities: readOnlyPreset },
                  { label: 'Full analyst', capabilities: fullPreset, disclosureProfile: 'labels' },
                ].map(preset => {
                  const selected = sameSet(form.capabilities, preset.capabilities);
                  return (
                    <button key={preset.label} type="button" aria-pressed={selected}
                      className={`btn text-xs ${selected ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setForm(f => ({ ...f, capabilities: preset.capabilities, ...(preset.disclosureProfile ? { disclosureProfile: preset.disclosureProfile } : {}) }))}>
                      {selected && <Check size={14} />} {preset.label}
                    </button>
                  );
                })}
                <span className="self-center text-xs text-textMuted">or pick below</span>
              </div>
              {catalog.map(cap => {
                const allowed = !role || (cap.sponsorRoles || []).includes(role);
                return (
                  <label key={cap.name} className={`flex items-center gap-2 text-sm ${allowed ? 'text-text' : 'text-textMuted'}`}>
                    <input type="checkbox" disabled={!allowed} checked={form.capabilities.includes(cap.name)} onChange={() => toggleCapability(cap.name)} />
                    {CAPABILITY_LABELS[cap.name] || cap.name}
                    {!allowed && <span className="text-xs">(not in your role)</span>}
                  </label>
                );
              })}
            </fieldset>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <label className="space-y-1 text-xs font-bold text-textMuted">Visible to the agent
                <select value={form.disclosureProfile} onChange={e => setForm(f => ({ ...f, disclosureProfile: e.target.value }))}
                  className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                  <option value="identifiers">Run status only, without dataset or sample names</option>
                  <option value="labels">Also dataset, sample and file names (needed to inspect results)</option>
                </select>
                {inspectWithoutLabels && (
                  <span role="alert" className="block font-normal text-warning">The agent will be refused when it inspects results unless it can see names and filenames.</span>
                )}
              </label>
              <label className="space-y-1 text-xs font-bold text-textMuted">Expires after
                <select value={form.lifetimeSeconds} onChange={e => setForm(f => ({ ...f, lifetimeSeconds: Number(e.target.value) }))}
                  className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                  {LIFETIMES.map(l => <option key={l.seconds} value={l.seconds}>{l.label}</option>)}
                </select>
              </label>
            </div>
            <details className="text-xs">
              <summary className="cursor-pointer font-bold text-textMuted">Limits · {form.maxOutstandingRuns} active run{Number(form.maxOutstandingRuns) === 1 ? '' : 's'}, {form.maxCpuHours} CPU-hours, {form.maxOpenProposals} open suggestions</summary>
            <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-3">
              <label className="space-y-1 text-xs font-bold text-textMuted">Max active runs
                <input type="number" min={0} max={10} value={form.maxOutstandingRuns} onChange={e => setForm(f => ({ ...f, maxOutstandingRuns: e.target.value }))}
                  className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
              </label>
              <label className="space-y-1 text-xs font-bold text-textMuted">Total compute budget (CPU-hours)
                <input type="number" min={0} max={1000} value={form.maxCpuHours} onChange={e => setForm(f => ({ ...f, maxCpuHours: e.target.value }))}
                  className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
              </label>
              <label className="space-y-1 text-xs font-bold text-textMuted">Max open suggestions
                <input type="number" min={0} max={50} value={form.maxOpenProposals} onChange={e => setForm(f => ({ ...f, maxOpenProposals: e.target.value }))}
                  className="w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text" />
              </label>
            </div>
            </details>
            <p className="text-xs text-textMuted">Never available to agents: data export, approving workflows, or accepting results. Their own R runs only in test spaces you create.</p>
            <button type="submit" disabled={Boolean(busy) || !form.agentName.trim() || form.capabilities.length === 0} className="btn btn-primary inline-flex items-center gap-2 text-sm">
              {busy === 'create' ? <Loader2 size={16} className="animate-spin" /> : <Bot size={16} />} Create agent and key
            </button>
            {!busy && (!form.agentName.trim() || form.capabilities.length === 0) && (
              <p className="text-xs text-textMuted">{!form.agentName.trim() ? 'Give the agent a name to create it.' : 'Choose at least one thing the agent may do.'}</p>
            )}
          </form>
          </details>

          <section className="space-y-3" aria-label="Your agents">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-text">Agents with access</h3>
                <p className="mt-1 text-sm text-textMuted">{data?.scope === 'project' ? 'All agents in this project.' : 'Agents you added.'}</p>
              </div>
              {delegations.length > 0 && <div className="flex flex-wrap gap-2">
                <button type="button" disabled={Boolean(busy)} onClick={() => mutateAndReload('kill:mine', () => api.revokeAllAgentDelegations(projectId, 'mine'))} className="btn btn-secondary text-sm">
                  <Power size={16} /> Revoke all my agents
                </button>
                {canManageProject && (
                  <button type="button" disabled={Boolean(busy)} onClick={() => mutateAndReload('kill:project', () => api.revokeAllAgentDelegations(projectId, 'project'))} className="btn btn-secondary text-sm text-danger">
                    <Power size={16} /> Revoke every agent in project
                  </button>
                )}
              </div>}
            </div>
            {delegations.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-textMuted">No agents have access yet. Add one above.</div>
            ) : delegations.map(d => (
              <article key={d.id} className="rounded-lg border border-border bg-surface p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-bold text-text">{d.agent.displayName}</p>
                      <span className="rounded border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-xs font-medium text-violet-700 dark:text-violet-300">agent</span>
                      <StatusBadge status={d.status} />
                    </div>
                    <p className="text-textMuted">Added by {d.sponsor.displayName}{Number(d.sponsor.userId) === Number(userId) ? ' (you)' : ''}{d.agent.clientLabel ? ` · Client: ${d.agent.clientLabel}` : ''}</p>
                    <p className="flex flex-wrap items-center gap-1 text-textMuted">
                      {d.capabilities.length} permission{d.capabilities.length === 1 ? '' : 's'}{d.capabilities.includes('workflow.executeApproved') && d.usage ? ` · ${cpuUsed(d.usage.reservedCpuSeconds)} of ${Math.round((d.policy.maxReservedCpuSeconds ?? 0) / 360) / 10} CPU-hours used` : ''}
                      <InfoTip label={`Permissions and limits of ${d.agent.displayName}`}>
                        <span className="block font-bold text-text">Can</span>
                        {d.capabilities.map((cap) => <span key={cap} className="block">• {CAPABILITY_LABELS[cap] || cap}</span>)}
                        <span className="block"><b className="text-text">Sees:</b> {d.disclosureProfile === 'labels' ? 'run status, IDs and names' : 'run status and internal IDs only'}</span>
                        <span className="block"><b className="text-text">Limits:</b> {d.policy.maxOpenProposals} open suggestion{d.policy.maxOpenProposals === 1 ? '' : 's'}, {d.policy.maxRequestsPerMinute} requests/min, {d.capabilities.includes('workflow.executeApproved') ? `${d.policy.maxOutstandingRuns ?? 0} active run${(d.policy.maxOutstandingRuns ?? 0) === 1 ? '' : 's'}, ${Math.round((d.policy.maxReservedCpuSeconds ?? 0) / 360) / 10} CPU-hours` : 'no runs'}</span>
                      </InfoTip>
                    </p>
                    <p className="text-textMuted">Expires {formatDate(d.expiresAt)}{d.revokedAt ? ` · Revoked ${formatDate(d.revokedAt)}${REVOKED_BECAUSE[d.revocationReason] || ''}` : ''}</p>
                  </div>
                  {d.status === 'active' && (
                    <div className="flex flex-wrap gap-2">
                      {Number(d.sponsor.userId) === Number(userId) && (
                        <button type="button" disabled={Boolean(busy)} onClick={() => issueCredential(d)} className="btn btn-secondary text-sm"><KeyRound size={16} /> New key</button>
                      )}
                      <button type="button" disabled={Boolean(busy)} onClick={() => { if (window.confirm(`Revoke ${d.agent.displayName}? Its keys stop working immediately and this cannot be undone.`)) mutateAndReload(`revoke:${d.id}`, () => api.revokeAgentDelegation(projectId, d.id)); }} className="btn btn-secondary text-sm text-danger">Revoke</button>
                    </div>
                  )}
                </div>
                {d.credentials.length > 0 && (
                  <ul className="mt-3 space-y-1 border-t border-border pt-3">
                    {d.credentials.map(c => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-xs text-textMuted">
                        <span><code>{c.hint}</code> · <StatusBadge status={c.status} /> · last used {formatDate(c.lastUsedAt)} · expires {formatDate(c.expiresAt)}</span>
                        {c.status === 'active' && d.status === 'active' && (
                          <button type="button" disabled={Boolean(busy)} onClick={() => mutateAndReload(`cred:${c.id}`, () => api.revokeAgentCredential(projectId, d.id, c.id))} className="text-danger underline">Revoke key</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </section>
        </TabPanel>
        <TabPanel idPrefix="agent-access" id="workflows" selected={section}>
          <AgentWorkflows projectId={projectId} role={role} onChanged={load} refreshToken={refreshToken}
            onOpenResult={onSelectAnalysisObject ? async (objectId, view) => {
              if (typeof refreshAnalysisObjects === 'function') await refreshAnalysisObjects(projectId);
              await onSelectAnalysisObject(projectId, objectId);
              setActiveTab?.(view || 'workspace');
            } : undefined} />
        </TabPanel>
        <TabPanel idPrefix="agent-access" id="sandboxes" selected={section}>
          <AgentSandboxes projectId={projectId} role={role} userId={userId} theme={theme} onChanged={load} refreshToken={refreshToken}
            onOpenResult={onSelectAnalysisObject ? async (objectId) => {
              if (typeof refreshAnalysisObjects === 'function') await refreshAnalysisObjects(projectId);
              await onSelectAnalysisObject(projectId, objectId);
              setActiveTab?.('workspace');
            } : undefined} />
        </TabPanel>
        <TabPanel idPrefix="agent-access" id="reports" selected={section}>
          <AgentReports projectId={projectId} role={role} refreshToken={refreshToken} />
        </TabPanel>
        <TabPanel idPrefix="agent-access" id="proposals" selected={section}>
          <section className="space-y-3" aria-label="Agent proposals">
            <div>
              <h3 className="text-lg font-bold text-text">Suggestions</h3>
              <p className="mt-1 text-sm text-textMuted">Code or method changes an agent suggests. They are shown as plain text and never run. Marking one as noted does not approve it.</p>
            </div>
            {proposals.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-textMuted">No suggestions yet.</div>
            ) : proposals.map(p => (
              <article key={p.id} className="rounded-lg border border-border bg-surface p-4 text-sm">
                <button type="button" onClick={() => toggleProposal(p)} aria-expanded={expanded === p.id} className="flex w-full items-start gap-2 text-left">
                  {expanded === p.id ? <ChevronDown size={16} className="mt-0.5" /> : <ChevronRight size={16} className="mt-0.5" />}
                  <span className="min-w-0 flex-1">
                    <span className="font-bold text-text">{p.title}</span>
                    <span className="ml-2 text-xs text-textMuted">{p.kind} · by {p.agent.displayName || 'agent'} · {formatDate(p.createdAt)}</span>
                  </span>
                  <StatusBadge status={p.reviewState} />
                </button>
                {expanded === p.id && (
                  <div className="mt-3 space-y-3">
                    {p.summary && <p className="whitespace-pre-wrap text-textMuted">{p.summary}</p>}
                    <pre className="max-h-96 overflow-auto rounded border border-border bg-background p-3 text-xs text-text">{proposalBody[p.id] ?? 'Loading…'}</pre>
                    <p className="text-xs text-textMuted">{p.bodyBytes} bytes <ExactDetails label="Exact proposal" items={[{ label: 'Proposal SHA-256', value: p.bodySha256 }]} /></p>
                    {p.reviewState === 'open' && role !== 'viewer' && (
                      <div className="space-y-2">
                        <textarea aria-label="Review note" maxLength={2000} value={reviewNote} onChange={e => setReviewNote(e.target.value)}
                          className="w-full rounded border border-border bg-background px-3 py-2 text-sm text-text" placeholder="Optional note" />
                        <div className="flex gap-2">
                          <button type="button" disabled={Boolean(busy)} onClick={() => mutateAndReload(`review:${p.id}`, () => api.reviewAgentProposal(projectId, p.id, 'noted', reviewNote.trim()))} className="btn btn-secondary text-sm">Note for later</button>
                          <button type="button" disabled={Boolean(busy)} onClick={() => mutateAndReload(`review:${p.id}`, () => api.reviewAgentProposal(projectId, p.id, 'declined', reviewNote.trim()))} className="btn btn-secondary text-sm text-danger">Decline</button>
                        </div>
                      </div>
                    )}
                    {p.reviewNote && <p className="text-xs text-textMuted">Review note: {p.reviewNote}</p>}
                  </div>
                )}
              </article>
            ))}
          </section>
        </TabPanel>
        <TabPanel idPrefix="agent-access" id="activity" selected={section}>
          <section className="space-y-3" aria-label="Agent activity">
            <h3 className="text-lg font-bold text-text">Activity</h3>
            {audit.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-textMuted">No agent activity recorded.</div>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border bg-surface text-xs">
                {groupAuditEvents(audit).map(({ event: e, count }) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2 text-textMuted">
                    <span className={`rounded border px-1.5 py-0.5 font-medium ${e.actor.kind === 'agent' ? 'border-violet-500/30 text-violet-700 dark:text-violet-300' : 'border-border'}`}>{e.actor.kind === 'agent' ? 'Agent' : 'Person'}</span>
                    <span className="min-w-0 flex-1">
                      <b className="text-text">{e.actor.displayName || e.actor.principalId || e.actor.userId}</b>{' '}
                      <span className={e.decision === 'denied' ? 'text-danger' : 'text-text'}>{auditActionText(e.action)}</span>
                      {count > 1 && ` (${count} times)`}
                      {e.reasonCode && `: ${auditReasonText(e.reasonCode)}`}
                    </span>
                    <span>{formatDate(e.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </TabPanel>
        </>}
      </div>
    </div>
  );
}
