import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Trash2, UserPlus, Users } from 'lucide-react';
import { publicErrorMessage } from '../publicError';
import PageHeader from '../components/PageHeader';
import RefreshButton from '../components/RefreshButton';

const ROLES = ['owner', 'admin', 'analyst', 'viewer'];
const ROLE_HELP = {
  owner: 'Full project and membership control. Only owners can grant or remove owner access.',
  admin: 'Can manage non-owner members and project resources.',
  analyst: 'Can create analyses, run approved workflows, and create branches from saved versions.',
  viewer: 'Can look at the project datasets, saved results and history, but not change them.',
};

// What the server says when a member change is refused, in the words a
// project owner would use. Only owners and admins reach these.
const MEMBER_MESSAGES = {
  'No user found with that email.': 'No Cairn account uses that email. Ask them to sign up first, then add them here.',
  'User is already a member of this project.': 'That person is already on this project.',
  'Cannot demote the last owner of the project.': 'A project needs at least one owner. Make someone else an owner first.',
  'Cannot remove the last owner of the project.': 'A project needs at least one owner. Make someone else an owner first.',
  'Project member not found.': 'That person is no longer on this project. Refresh the list.',
  'A member email is required.': 'Enter the email of the person to add.',
};

function parseError(error, fallback) {
  if (!error) return fallback;
  const raw = typeof error.message === 'string' ? error.message.trim() : '';
  if (MEMBER_MESSAGES[raw]) return MEMBER_MESSAGES[raw];
  try {
    const parsed = JSON.parse(error.message);
    return publicErrorMessage(parsed.error || fallback, fallback);
  } catch {
    return publicErrorMessage(error.message || fallback, fallback);
  }
}

function ErrorNotice({ message, className = '' }) {
  return (
    <div role="alert" className={`rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger ${className}`}>
      <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Not changed</div>
      <p className="mt-1 text-sm">{message}</p>
    </div>
  );
}

function roleBadge(role) {
  const tones = {
    owner: 'border-primary/30 bg-primary/10 text-primary',
    admin: 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300',
    analyst: 'border-success/30 bg-success/10 text-success',
    viewer: 'border-border bg-surface text-textMuted',
  };
  return tones[role] || tones.viewer;
}

export default function Collaborators(props) {
  const { currentWs } = props;
  const activeProjectId = currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  // Membership mutations are project-specific. Remounting the stateful body on
  // a project switch prevents even the first pre-effect render from carrying a
  // typed email, confirmation, mutation, or error into the next project.
  return <CollaboratorsProject key={activeProjectId || 'no-project'} {...props} activeProjectId={activeProjectId} />;
}

function CollaboratorsProject({ currentWs, userId, refreshProjects, activeProjectId }) {
  const activeProject = currentWs?.projects?.find(project => project.id === activeProjectId) || null;
  const cachedActorRole = activeProject?.role || null;
  const activeProjectRef = useRef(activeProjectId);
  const loadRequestRef = useRef(0);
  const mountedRef = useRef(true);
  activeProjectRef.current = activeProjectId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [observedActor, setObservedActor] = useState({ projectId: activeProjectId, role: cachedActorRole });
  const actorRole = observedActor.projectId === activeProjectId ? observedActor.role : cachedActorRole;
  const canManage = actorRole === 'owner' || actorRole === 'admin';
  const availableAddRoles = actorRole === 'owner' ? ROLES : ROLES.filter(role => role !== 'owner');

  const [memberResult, setMemberResult] = useState({ projectId: null, rows: [] });
  const members = memberResult.projectId === activeProjectId ? memberResult.rows : [];
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // Where to show the error: 'add', a member's userId, or null for the page banner.
  const [errorTarget, setErrorTarget] = useState(null);
  const [mutation, setMutation] = useState(null);
  const [email, setEmail] = useState('');
  const [emailProblem, setEmailProblem] = useState('');
  const [newRole, setNewRole] = useState('viewer');
  const [confirmRemoveKey, setConfirmRemoveKey] = useState(null);
  // A role picked but not applied yet: owner access, or your own role.
  const [roleToConfirm, setRoleToConfirm] = useState(null);
  const mutationInProgress = Boolean(mutation);
  const interactionBlocked = loading || mutationInProgress;

  useEffect(() => {
    loadRequestRef.current += 1;
    setMemberResult({ projectId: activeProjectId, rows: [] });
    setObservedActor({ projectId: activeProjectId, role: cachedActorRole });
    setConfirmRemoveKey(null);
    setRoleToConfirm(null);
    setMutation(null);
    setLoading(false);
    setEmail('');
    setNewRole('viewer');
    setError(null);
    setErrorTarget(null);
  }, [activeProjectId, cachedActorRole]);

  const loadMembers = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    const projectId = activeProjectId;
    if (!activeProjectId) {
      setMemberResult({ projectId: null, rows: [] });
      setLoading(false);
      setError(null);
      setErrorTarget(null);
      return;
    }
    const api = window.electronAPI || {};
    if (!api.listProjectMembers) {
      setMemberResult({ projectId, rows: [] });
      setObservedActor({ projectId, role: null });
      setLoading(false);
      setError('Project members are temporarily unavailable.');
      return;
    }
    setLoading(true);
    setMemberResult({ projectId, rows: [] });
    setError(null);
    setErrorTarget(null);
    try {
      const rows = await api.listProjectMembers(activeProjectId);
      if (activeProjectRef.current !== projectId || loadRequestRef.current !== requestId) return;
      const nextRows = Array.isArray(rows) ? rows : [];
      setMemberResult({ projectId, rows: nextRows });
      if (userId != null) {
        const currentMember = nextRows.find(member => Number(member.userId) === Number(userId));
        const currentRole = currentMember?.role || null;
        setObservedActor({ projectId, role: currentRole });
        if (currentRole !== cachedActorRole && typeof refreshProjects === 'function') {
          await refreshProjects();
        }
      }
    } catch (err) {
      if (activeProjectRef.current !== projectId || loadRequestRef.current !== requestId) return;
      setMemberResult({ projectId, rows: [] });
      setObservedActor({ projectId, role: null });
      setError(parseError(err, 'Failed to load project members.'));
      if (typeof refreshProjects === 'function') await refreshProjects();
    } finally {
      if (activeProjectRef.current === projectId && loadRequestRef.current === requestId) {
        setLoading(false);
      }
    }
  }, [activeProjectId, cachedActorRole, refreshProjects, userId]);

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    if (!availableAddRoles.includes(newRole)) setNewRole('viewer');
  }, [availableAddRoles, newRole]);

  const memberCountText = useMemo(() => (
    `${members.length} member${members.length === 1 ? '' : 's'}`
  ), [members.length]);

  const addMember = async event => {
    event.preventDefault();
    const api = window.electronAPI || {};
    const projectId = activeProjectId;
    if (!projectId || !email.trim() || !api.addProjectMember || interactionBlocked) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setEmailProblem('Enter a full email address, like researcher@example.org.'); return; }
    setEmailProblem('');
    setMutation('add');
    setError(null);
    setErrorTarget(null);
    try {
      await api.addProjectMember(projectId, email.trim(), newRole);
      if (activeProjectRef.current !== projectId) return;
      setEmail('');
      setNewRole('viewer');
      await loadMembers();
    } catch (err) {
      if (activeProjectRef.current !== projectId) return;
      setErrorTarget('add');
      setError(parseError(err, 'Failed to add project member.'));
      if (typeof refreshProjects === 'function') await refreshProjects();
    } finally {
      if (activeProjectRef.current === projectId) setMutation(null);
    }
  };

  const chooseRole = (member, role) => {
    if (member.role === role || interactionBlocked) return;
    setConfirmRemoveKey(null);
    if (role === 'owner' || Number(member.userId) === Number(userId)) {
      setRoleToConfirm({ userId: member.userId, role });
      return;
    }
    setRoleToConfirm(null);
    changeRole(member, role);
  };

  const changeRole = async (member, role) => {
    const api = window.electronAPI || {};
    const projectId = activeProjectId;
    if (!projectId || !api.updateProjectMemberRole || member.role === role || interactionBlocked) return;
    setMutation(`role:${member.userId}`);
    setError(null);
    setErrorTarget(null);
    try {
      await api.updateProjectMemberRole(projectId, member.userId, role);
      if (activeProjectRef.current !== projectId) return;
      await loadMembers();
      if (Number(member.userId) === Number(userId) && typeof refreshProjects === 'function') {
        await refreshProjects();
      }
    } catch (err) {
      if (!mountedRef.current || activeProjectRef.current !== projectId) return;
      const message = parseError(err, 'Failed to update the member role.');
      await loadMembers();
      if (typeof refreshProjects === 'function') await refreshProjects();
      if (!mountedRef.current || activeProjectRef.current !== projectId) return;
      setErrorTarget(member.userId);
      setError(message);
    } finally {
      if (activeProjectRef.current === projectId) { setMutation(null); setRoleToConfirm(null); }
    }
  };

  const removeMember = async member => {
    const api = window.electronAPI || {};
    const projectId = activeProjectId;
    if (!projectId || !api.removeProjectMember || interactionBlocked) return;
    setMutation(`remove:${member.userId}`);
    setError(null);
    setErrorTarget(null);
    try {
      await api.removeProjectMember(projectId, member.userId);
      if (activeProjectRef.current !== projectId) return;
      setConfirmRemoveKey(null);
      if (Number(member.userId) === Number(userId) && typeof refreshProjects === 'function') {
        await refreshProjects();
      } else {
        await loadMembers();
      }
    } catch (err) {
      if (!mountedRef.current || activeProjectRef.current !== projectId) return;
      const message = parseError(err, 'Failed to remove the project member.');
      await loadMembers();
      if (typeof refreshProjects === 'function') await refreshProjects();
      if (!mountedRef.current || activeProjectRef.current !== projectId) return;
      setErrorTarget(member.userId);
      setError(message);
    } finally {
      if (activeProjectRef.current === projectId) setMutation(null);
    }
  };

  // Show a failed change next to what was changed, so the page does not shift
  // under the control that was just used. Fall back to the page banner.
  const errorShownInPlace = errorTarget === 'add'
    ? canManage
    : errorTarget !== null && members.some(member => member.userId === errorTarget);

  if (!activeProjectId) {
    return (
      <div className="page-scroll custom-scrollbar">
        <div className="page-column empty-note">
          <h2 className="text-lg font-semibold text-text">Select a project</h2>
          <p className="mt-1 text-sm text-textMuted">Membership and roles are scoped to the selected research project.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="page-column space-y-7">
        <PageHeader title="Collaborators" icon={Users}
          titleAction={<RefreshButton onClick={loadMembers} disabled={interactionBlocked} loading={loading} />}>
            <div className="mt-3 flex flex-wrap gap-2">
              {actorRole && <span className={`rounded border px-2 py-0.5 text-xs font-medium ${roleBadge(actorRole)}`}>Your role: {actorRole}</span>}
              {members.length > 0 && <span className="rounded border border-border px-2 py-0.5 text-xs font-medium text-textMuted">{memberCountText}</span>}
            </div>
        </PageHeader>

        {error && !errorShownInPlace && <ErrorNotice message={error} />}

        {canManage && (
          <form noValidate onSubmit={addMember} className="panel">
            <div className="mb-4">
              <h3 className="flex items-center gap-2 text-lg font-bold text-text">Add a member</h3>
              <p className="mt-1 text-sm text-textMuted">The user must already have an account. This is immediate membership, not an emailed invitation.</p>
            </div>
            <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[minmax(0,1fr)_240px_auto]">
              <label className="block space-y-1 text-xs font-bold text-textMuted">
                Account email
                <input
                  type="email"
                  required
                  value={email}
                  onChange={event => { setEmail(event.target.value); setEmailProblem(''); }}
                  placeholder="researcher@example.org"
                  aria-invalid={emailProblem ? true : undefined}
                  aria-describedby={emailProblem ? 'collaborator-email-problem' : undefined}
                  className={`mt-1 block h-10 w-full rounded border bg-background px-3 py-2 text-sm font-normal text-text focus:border-primary focus:outline-none ${emailProblem ? 'border-danger' : 'border-border'}`}
                />
                {emailProblem && <span id="collaborator-email-problem" className="block text-xs font-normal text-danger">{emailProblem}</span>}
              </label>
              <div><label className="block space-y-1 text-xs font-bold text-textMuted">
                Role
                <select value={newRole} onChange={event => setNewRole(event.target.value)} className="mt-1 block h-10 w-full rounded border border-border bg-background px-3 py-2 text-sm font-normal text-text">
                  {availableAddRoles.map(role => <option key={role} value={role}>{role.charAt(0).toUpperCase() + role.slice(1)}</option>)}
                </select>
              </label><p className="mt-1.5 text-xs text-textMuted">{ROLE_HELP[newRole]}</p></div>
              <button type="submit" disabled={interactionBlocked || !email.trim()} className="btn btn-primary inline-flex h-10 items-center justify-center gap-2 text-sm md:mt-[1.375rem]">
                {mutation === 'add' ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
                Add member
              </button>
            </div>
            {error && errorTarget === 'add' && <ErrorNotice message={error} className="mt-4" />}
          </form>
        )}

        <section className="space-y-3">
          <div>
            <h3 className="text-lg font-bold text-text">Project members</h3>
          </div>

          {loading && members.length === 0 ? (
            <div className="flex h-40 items-center justify-center rounded-lg border border-border bg-surface"><Loader2 size={28} className="animate-spin text-primary" /></div>
          ) : members.length === 0 ? (
            <p className="text-sm text-textMuted">The member list could not be loaded. Refresh to try again.</p>
          ) : (
            <div className="space-y-2">
              {members.map(member => {
                const isOwnerTarget = member.role === 'owner';
                const adminBlocked = actorRole === 'admin' && isOwnerTarget;
                // The server refuses to remove or demote the only owner; say so up front.
                const soleOwner = isOwnerTarget && members.filter(other => other.role === 'owner').length === 1;
                const editable = canManage && !adminBlocked;
                const busy = mutation?.endsWith(`:${member.userId}`);
                const removeKey = `${activeProjectId}:${member.userId}`;
                const confirming = confirmRemoveKey === removeKey;
                const pendingRole = roleToConfirm?.userId === member.userId ? roleToConfirm.role : null;
                const isSelf = Number(member.userId) === Number(userId);
                const roleOptions = actorRole === 'owner' ? ROLES : ROLES.filter(role => role !== 'owner');
                return (
                  <div key={member.userId} className="panel">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate font-bold text-text">{member.displayName || member.email}</p>
                          {Number(member.userId) === Number(userId) && <span className="text-xs text-textMuted">(you)</span>}
                          <span className={`rounded border px-2 py-0.5 text-xs font-medium capitalize ${roleBadge(member.role)}`}>{member.role}</span>
                        </div>
                        <p className="mt-1 truncate text-sm text-textMuted">{member.email}</p>
                        <p className="mt-2 text-xs text-textMuted">{ROLE_HELP[member.role]}</p>
                        {soleOwner && canManage && <p className="mt-1 text-xs text-textMuted">The only owner cannot be removed or given another role. Make someone else an owner first.</p>}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {!soleOwner && <select
                          aria-label={`Role for ${member.email}`}
                          value={pendingRole || member.role}
                          disabled={!editable || soleOwner || interactionBlocked}
                          title={soleOwner ? 'A project needs at least one owner. Make someone else an owner first.' : undefined}
                          onChange={event => chooseRole(member, event.target.value)}
                          className="rounded border border-border bg-background px-2 py-2 text-sm text-text disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {(roleOptions.includes(member.role) ? roleOptions : [member.role, ...roleOptions]).map(role => <option key={role} value={role}>{role.charAt(0).toUpperCase() + role.slice(1)}</option>)}
                        </select>}
                        {confirming ? (
                          <div className="flex items-center gap-2">
                            <button aria-label={`Confirm remove ${member.email} from ${activeProject?.name || 'this project'}`} onClick={() => removeMember(member)} disabled={interactionBlocked} className="btn border-danger/40 bg-danger/10 text-xs text-danger hover:bg-danger/20">Confirm remove</button>
                            <button aria-label={`Keep ${member.email}`} onClick={() => setConfirmRemoveKey(null)} disabled={interactionBlocked} className="btn btn-secondary text-xs">Keep</button>
                          </div>
                        ) : !soleOwner && (
                          <button
                            aria-label={`Remove ${member.email}`}
                            onClick={() => { setRoleToConfirm(null); setConfirmRemoveKey(removeKey); }}
                            disabled={!editable || interactionBlocked}
                            className="btn btn-secondary inline-flex items-center gap-2 text-xs text-danger disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                    {pendingRole && (
                      <div role="group" aria-label={`Confirm role for ${member.email}`} className="mt-4 rounded-lg border border-border bg-background p-3">
                        <p className="text-sm text-text">{isSelf
                          ? `Change your own role to ${pendingRole}? You will lose what you can do as ${actorRole}, and someone else would have to give it back.`
                          : `Make ${member.displayName || member.email} an owner? Owners can change anything in this project and can remove any member, including you.`}</p>
                        <div className="mt-2 flex items-center gap-2">
                          <button onClick={() => changeRole(member, pendingRole)} disabled={interactionBlocked} className="btn btn-primary text-xs">{isSelf ? 'Change my role' : 'Make owner'}</button>
                          <button onClick={() => setRoleToConfirm(null)} disabled={interactionBlocked} className="btn btn-secondary text-xs">Cancel</button>
                        </div>
                      </div>
                    )}
                    {error && errorTarget === member.userId && <ErrorNotice message={error} className="mt-4" />}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
