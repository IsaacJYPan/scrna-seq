import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2, ChevronDown, ChevronLeft, FileText, FolderOpen, GitBranch, History, Images,
  Bot, ListChecks, Lock, LogOut, Menu, Microscope, Moon, Network, NotebookPen, SquareTerminal, Sun, TestTubes,
  UserRound, Users, Workflow, Cpu,
} from 'lucide-react';
import { buildPipelineSidebarSections } from '../pipelines/pipelineRegistry';
import { sentenceCase } from '../sentenceCase';
import { workflowTabAvailability } from '../../shared/workflowState.mjs';
import { APP_NAME } from '../brand';

const PROJECT_IDS = ['study-design', 'pipeline-manager'];
const ADVANCED_IDS = ['expert-r', 'agent-notebook'];
const RESULT_IDS = ['history', 'branches', 'lineage', 'publication', 'validation'];
const SETTINGS_IDS = ['team', 'agents'];

const PRIMARY_DESTINATION_IDS = new Set([
  'workspace', 'analyses', 'pipeline-manager', 'branches', 'study-design', 'expert-r',
  'team', 'agent-notebook', 'agents', 'history', 'lineage', 'publication', 'validation',
]);

const DEFAULT_CLOSED_GROUPS = ['pipeline-explore', 'pipeline-results', 'advanced'];

// The tissue map only means something for spatial data. Objects saved before
// modality was recorded are recognised by their spatial assay or source.
function isSpatialDataset(object) {
  if (!object) return false;
  const metadata = object.metadata || {};
  if (metadata.modality === 'spatial') return true;
  if (metadata.supportedWorkflow === 'spatial.seurat.v1' || metadata.source === 'spatial.seurat.v1') return true;
  if (/visium/i.test(String(metadata.sourceType || metadata.platform || ''))) return true;
  return Array.isArray(object.assays) && object.assays.includes('Spatial');
}

function researcherLabel(value) {
  if (value === 'Expert R') return 'R console';
  return value;
}

function NavButton({ item, disabled = false, activeTab, onSelect, figuresCount }) {
  const Icon = item.icon;
  const isActive = activeTab === item.id;
  const isDisabled = disabled || item.disabled;
  return <button
    onClick={() => { if (!isDisabled) onSelect(item.id); }}
    aria-current={isActive ? 'page' : undefined}
    data-destination={item.id}
    disabled={isDisabled && !item.lockReason}
    aria-disabled={isDisabled || undefined}
    aria-describedby={item.lockReason ? `${item.id}-dependency` : undefined}
    title={item.status || researcherLabel(item.label)}
    aria-label={item.status ? `${researcherLabel(item.label)}, ${item.status}` : researcherLabel(item.label)}
    className={`nav-item relative w-full flex items-center gap-3 px-3 py-2 rounded-lg border text-sm transition-colors group
      ${isDisabled ? 'cursor-not-allowed' : ''} ${isDisabled && !item.lockReason ? 'opacity-45' : ''}
      ${isActive ? 'nav-item-active border-primary/30 bg-primary/10 text-text' : 'border-transparent text-textMuted hover:bg-black/5 hover:text-text'}`}
  >
    {Icon ? <Icon size={18} className={`${isActive ? 'text-primary' : 'text-textMuted'} group-hover:text-text flex-shrink-0`} strokeWidth={1.75} aria-hidden="true" />
      : <span className="w-[18px] flex-shrink-0" aria-hidden="true" />}
    <span className="min-w-0 flex-1 truncate text-left">{sentenceCase(researcherLabel(item.label))}</span>
    {item.lockReason && <>
      <Lock size={13} className="flex-shrink-0" aria-hidden="true" />
      <span id={`${item.id}-dependency`} role="tooltip" className="pointer-events-none absolute inset-x-0 top-full z-30 hidden rounded border border-border bg-surface p-2 text-left text-xs text-text shadow group-hover:block group-focus:block">{item.lockReason}</span>
    </>}
    {item.id === 'publication' && figuresCount > 0 && <span className="text-xs font-bold px-1.5 py-0.5 rounded text-text bg-blue-500/10 border border-blue-500/20">{figuresCount}</span>}
    {item.done && <CheckCircle2 size={14} className="text-success flex-shrink-0" />}
  </button>;
}

function NavSection({ id, label, open, active, onToggle, children }) {
  return <section className="space-y-1">
    <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={`navigation-group-${id}`}
      aria-disabled={active || undefined} title={active ? 'This group contains the current page' : undefined}
      className="nav-group-label flex min-h-9 w-full items-center gap-2 rounded px-2 text-left text-textMuted hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <ChevronDown size={14} className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? '' : '-rotate-90'}`} aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words leading-relaxed">{sentenceCase(label)}</span>
    </button>
    <div id={`navigation-group-${id}`} hidden={!open} className="space-y-0.5">{children}</div>
  </section>;
}

export default function Sidebar({
  activeTab,
  setActiveTab,
  workspaces = [],
  activeWsIndex = 0,
  selectedObjects = [],
  user,
  onLogout,
  pipelineState = {},
  activePipeline = null,
  activeWorkflow = null,
  theme = 'dark',
  setTheme,
  figuresCount = 0,
  deploymentPolicy = {},
}) {
  const shellRef = useRef(null);
  const navigationScrollRef = useRef(null);
  const previousNarrowRef = useRef(window.innerWidth < 1024);
  const focusExpandAfterBreakpointRef = useRef(false);
  // Explore, Analyze and Advanced start folded so the workflow steps lead; a group
  // holding the current page always opens.
  const [closedGroups, setClosedGroups] = useState(() => new Set(DEFAULT_CLOSED_GROUPS));
  const [isPhone, setIsPhone] = useState(() => window.innerWidth < 640);
  const expandRef = useRef(null);
  const collapseRef = useRef(null);
  const [isNarrow, setIsNarrow] = useState(() => (
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  ));
  const [isCollapsed, setIsCollapsed] = useState(() => (
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  ));
  const isCollapsedRef = useRef(isCollapsed);
  isCollapsedRef.current = isCollapsed;
  // Whether the sidebar was open on a wide screen before the window narrowed,
  // so widening again brings it back instead of leaving it hidden.
  const expandedWhenWideRef = useRef(true);

  useEffect(() => {
    const collapseForNarrowViewport = () => {
      const narrow = window.innerWidth < 1024;
      setIsNarrow(narrow);
      setIsPhone(window.innerWidth < 640);
      if (!narrow && previousNarrowRef.current && expandedWhenWideRef.current) setIsCollapsed(false);
      if (narrow && !previousNarrowRef.current) {
        expandedWhenWideRef.current = !isCollapsedRef.current;
        const aside = shellRef.current?.querySelector('aside');
        if (!isCollapsedRef.current && aside?.contains(document.activeElement)) {
          focusExpandAfterBreakpointRef.current = true;
        }
        setIsCollapsed(true);
      }
      previousNarrowRef.current = narrow;
    };
    collapseForNarrowViewport();
    window.addEventListener('resize', collapseForNarrowViewport);
    return () => window.removeEventListener('resize', collapseForNarrowViewport);
  }, []);

  useEffect(() => {
    if (!isNarrow || !isCollapsed || !focusExpandAfterBreakpointRef.current) return;
    focusExpandAfterBreakpointRef.current = false;
    expandRef.current?.focus({ preventScroll: true });
  }, [isNarrow, isCollapsed]);

  useEffect(() => {
    if (!isNarrow || isCollapsed) return;
    const previousFocus = document.activeElement;
    const expand = expandRef.current;
    const main = shellRef.current?.parentElement.querySelector('main');
    const previousInert = main?.inert;
    if (main) main.inert = true;
    collapseRef.current?.focus({ preventScroll: true });
    return () => {
      if (main) main.inert = previousInert;
      if (expand?.isConnected && !expand.hidden) expand.focus({ preventScroll: true });
      else if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [isNarrow, isCollapsed]);

  const handleDrawerKeyDown = (event) => {
    if (!isNarrow || isCollapsed) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setIsCollapsed(true);
    }
    if (event.key !== 'Tab') return;
    const controls = [...shellRef.current.querySelector('aside').querySelectorAll('button:not([disabled]):not([tabindex="-1"])')]
      .filter(element => element.getClientRects().length > 0);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  const collapseAfterMobileNavigation = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setIsCollapsed(true);
    }
  };

  const currentWorkspace = workspaces[activeWsIndex];
  const hasData = selectedObjects.length > 0;
  const hasProject = !!currentWorkspace?.selectedProjectId || (currentWorkspace?.projects || []).length > 0;
  // Project destinations remain available when a selected workflow replaces
  // the generated analysis navigation.
  const pipelineSections = (activeWorkflow ? [{ id: 'workflow', label: activeWorkflow.package.name,
    items: activeWorkflow.package.tabs.map(tab => {
      const availability = workflowTabAvailability(activeWorkflow.package, activeWorkflow.state, tab);
      return { id: `workflow:${tab.id}`, label: tab.label, disabled: !availability.ready, lockReason: availability.reason };
    }) }] : buildPipelineSidebarSections(activePipeline, pipelineState))
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => !PRIMARY_DESTINATION_IDS.has(item.id)),
    }))
    .map((section) => ({
      ...section,
      items: activeWorkflow || hasData ? section.items : section.items.filter((item) => !item.requiresObject),
    }))
    .map((section) => ({
      ...section,
      items: hasData && !isSpatialDataset(selectedObjects[0]) ? section.items.filter((item) => item.id !== 'tissue') : section.items,
    }))
    .filter((section) => section.items.length > 0);
  const groupActive = items => items.some(item => item.id === activeTab);
  const toggleGroup = (id, active) => {
    if (active) return;
    setClosedGroups(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // A group opened because it holds the current page stays open after the
  // person moves on, so the list does not fold under the pointer.
  const activeGroupId = PROJECT_IDS.includes(activeTab) ? 'project'
    : ADVANCED_IDS.includes(activeTab) ? 'advanced'
    : RESULT_IDS.includes(activeTab) ? 'results'
      : SETTINGS_IDS.includes(activeTab) ? 'settings'
        : pipelineSections.find(section => groupActive(section.items))?.id;
  useEffect(() => {
    if (!activeGroupId) return;
    setClosedGroups(previous => {
      if (!previous.has(activeGroupId)) return previous;
      const next = new Set(previous);
      next.delete(activeGroupId);
      return next;
    });
  }, [activeGroupId]);

  useEffect(() => {
    if (isCollapsed) return;
    const scroll = navigationScrollRef.current;
    const active = scroll?.querySelector('[aria-current="page"]');
    if (!scroll || !active) return;
    const frame = requestAnimationFrame(() => {
      const bounds = scroll.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.top < bounds.top) scroll.scrollTop -= bounds.top - item.top;
      else if (item.bottom > bounds.bottom) scroll.scrollTop += item.bottom - bounds.bottom;
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab, closedGroups, isCollapsed]);

  const navProps = {
    activeTab, figuresCount,
    onSelect: id => { setActiveTab(id); collapseAfterMobileNavigation(); },
  };

  return (
    <div ref={shellRef} onKeyDown={handleDrawerKeyDown} className="relative z-20 flex h-14 w-full shrink-0 sm:h-full sm:w-[72px] lg:w-auto">
      <nav aria-label="Account and navigation controls" inert={isNarrow && !isCollapsed} className="nav-rail relative z-50 flex h-14 w-full shrink-0 items-center gap-2 px-3 sm:h-full sm:w-[72px] sm:flex-col sm:px-0 sm:py-3">
        <div className="nav-rail-mark flex h-9 w-9 shrink-0 items-center justify-center sm:mb-1 sm:h-11 sm:w-11" title={APP_NAME}>
          <Microscope size={22} strokeWidth={1.75} aria-hidden="true" />
        </div>

          <button
            ref={expandRef}
            type="button"
            onClick={() => setIsCollapsed(false)}
            aria-label="Expand sidebar"
            aria-controls="workspace-navigation"
            aria-expanded={!isCollapsed}
            hidden={!isCollapsed}
            className={`nav-rail-button h-11 w-11 shrink-0 rounded-md transition-colors flex-col items-center justify-center gap-0.5 sm:w-14 ${isCollapsed ? 'flex' : 'hidden'}`}
            title="Expand sidebar"
          >
            <Menu size={16} aria-hidden="true" /><span className="hidden text-[10px] leading-3 sm:block">Menu</span>
          </button>

        {isCollapsed && !isPhone && hasProject && (
          <div className="hidden flex-col items-center gap-1 sm:flex" role="group" aria-label="Main pages">
            {[
              { id: 'workspace', label: 'Projects', icon: FolderOpen },
              { id: 'analyses', label: 'Analyses', icon: FileText },
              { id: 'study-design', label: 'Study design', icon: TestTubes },
              { id: 'pipeline-manager', label: 'Pipelines', icon: Workflow },
              { id: 'history', label: 'Runs & results', icon: History },
              ...(deploymentPolicy.demoMode ? [] : [{ id: 'agent-notebook', label: 'Agent activity', icon: NotebookPen }]),
              { id: 'branches', label: 'Analysis branches', icon: GitBranch },
              { id: 'team', label: 'Collaborators', icon: Users },
            ].map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" title={label} aria-label={label}
                aria-current={activeTab === id ? 'page' : undefined}
                onClick={() => setActiveTab(id)}
                className={`nav-rail-button flex h-10 w-10 items-center justify-center rounded-md transition-colors ${activeTab === id ? 'nav-rail-button-active' : ''}`}>
                <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        <span className="nav-rail-title min-w-0 flex-1 truncate text-sm font-semibold sm:hidden">{currentWorkspace?.name || APP_NAME}</span>
        <div className="nav-rail-divider my-1 hidden h-px w-8 sm:block" />

        <div className="hidden flex-1 sm:block" />

        {!isPhone && user && (
          <div className="relative mb-2 mt-auto hidden w-full flex-col items-center gap-2 sm:flex">
            <button
              aria-label="Compute"
              aria-current={activeTab === 'compute' ? 'page' : undefined}
              className={`nav-rail-button w-14 rounded-md py-1.5 transition-colors duration-150 flex flex-col items-center justify-center gap-0.5 ${activeTab === 'compute' ? 'nav-rail-button-active' : ''}`}
              onClick={() => { setActiveTab('compute'); collapseAfterMobileNavigation(); }}
              title="Compute"
            >
              <Cpu size={18} aria-hidden="true" /><span className="text-[10px] leading-3">Compute</span>
            </button>
            <button
              aria-label="Account security"
              aria-current={activeTab === 'account' ? 'page' : undefined}
              className={`nav-rail-button w-14 rounded-md py-1.5 transition-colors duration-150 flex flex-col items-center justify-center gap-0.5 ${activeTab === 'account' ? 'nav-rail-button-active' : ''}`}
              onClick={() => { setActiveTab('account'); collapseAfterMobileNavigation(); }}
              title="Account security"
            >
              <UserRound size={18} aria-hidden="true" /><span className="text-[10px] leading-3">Account</span>
            </button>
            <button
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="nav-rail-button w-14 rounded-md py-1.5 transition-colors duration-150 flex flex-col items-center justify-center gap-0.5"
              onClick={() => setTheme?.(theme === 'dark' ? 'light' : 'dark')}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}<span className="text-[10px] leading-3">{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              aria-label="Log out"
              className="nav-rail-button nav-rail-button-danger w-14 rounded-md py-1.5 transition-colors duration-150 flex flex-col items-center justify-center gap-0.5"
              onClick={onLogout}
              title="Log out"
            >
              <LogOut size={18} className="ml-0.5" aria-hidden="true" /><span className="text-[10px] leading-3">Log out</span>
            </button>
          </div>
        )}
      </nav>

      {isNarrow && !isCollapsed && <button
        type="button"
        aria-label="Close navigation overlay"
        tabIndex={-1}
        onClick={() => setIsCollapsed(true)}
        className="fixed inset-0 top-14 z-30 bg-black/25 dark:bg-black/45 sm:left-[72px] sm:top-0 lg:hidden"
      />}
      <aside
        id="workspace-navigation"
        aria-label="Workspace navigation"
        role={isNarrow && !isCollapsed ? 'dialog' : undefined}
        aria-modal={isNarrow && !isCollapsed ? true : undefined}
        aria-hidden={isCollapsed || undefined}
        inert={isCollapsed}
        className={`fixed bottom-0 left-0 top-14 z-40 w-[min(320px,100vw)] overflow-hidden bg-surface transition-[width,transform] duration-200 ease-out motion-reduce:transition-none sm:left-[72px] sm:top-0 sm:w-60 lg:static lg:h-full lg:shadow-none lg:border-r lg:border-border ${isCollapsed ? '-translate-x-full pointer-events-none lg:w-0 lg:translate-x-0' : 'translate-x-0 shadow-xl lg:w-60'}`}
      >
        <div className="flex h-full w-[min(320px,100vw)] flex-col sm:w-60">
        <button
          ref={collapseRef}
          type="button"
          aria-label="Collapse sidebar"
          className="h-12 w-full shrink-0 flex items-center px-4 border-b border-border hover:bg-black/5 transition-colors cursor-pointer group text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          onClick={() => setIsCollapsed(true)}
        >
          <span className="nav-workspace-name text-text truncate flex-1 leading-none">{currentWorkspace?.name || APP_NAME}</span>
          <ChevronLeft size={18} className="text-slate-400 group-hover:text-text" />
        </button>

        <div className="shrink-0 border-b border-border py-2 pl-2 pr-4">
          <NavButton {...navProps} item={{ id: 'workspace', label: 'Projects', icon: FolderOpen, status: hasProject ? 'Project selected' : 'Select project' }} />
          <NavButton {...navProps} item={{ id: 'analyses', label: 'Analyses', icon: FileText }} disabled={!hasProject} />
        </div>
        <div ref={navigationScrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-2 space-y-3 custom-scrollbar" style={{ scrollbarGutter: 'stable' }}>
          <NavSection id="project" label="Project" active={PROJECT_IDS.includes(activeTab)} open={!closedGroups.has('project') || PROJECT_IDS.includes(activeTab)} onToggle={() => toggleGroup('project', PROJECT_IDS.includes(activeTab))}>
            <NavButton {...navProps} item={{ id: 'study-design', label: 'Study Design', icon: TestTubes, status: hasProject ? 'Samples & contrasts' : 'Select project' }} disabled={!hasProject} />
            <NavButton {...navProps} item={{ id: 'pipeline-manager', label: 'Pipelines', icon: Workflow, status: hasProject ? 'Project selection' : 'Select project' }} disabled={!hasProject} />
          </NavSection>
          {pipelineSections.map(section => (
            <NavSection key={section.id} id={section.id} label={researcherLabel(section.label)} active={groupActive(section.items)} open={!closedGroups.has(section.id) || groupActive(section.items)} onToggle={() => toggleGroup(section.id, groupActive(section.items))}>
              {section.items.map(item => {
                const blockedExpertR = (deploymentPolicy.demoMode === true || deploymentPolicy.expertRStatus?.state === 'demo-disabled')
                  && item.id === 'expert-r';
                const visibleItem = blockedExpertR
                    ? { ...item, status: 'Not configured' }
                    : item;
                return (
                  <NavButton {...navProps}
                    key={item.id}
                    item={visibleItem}
                    disabled={blockedExpertR
                      || (item.requiresObject && !hasData)
                      || (item.requiresProject && !hasProject)}
                  />
                );
              })}
            </NavSection>
          ))}

          <NavSection id="results" label="Results" active={RESULT_IDS.includes(activeTab)} open={!closedGroups.has('results') || RESULT_IDS.includes(activeTab)} onToggle={() => toggleGroup('results', RESULT_IDS.includes(activeTab))}>
            <NavButton {...navProps} item={{ id: 'history', label: 'Runs & Results', icon: History }} disabled={!hasProject} />
            <NavButton {...navProps} item={{ id: 'branches', label: 'Analysis Branches', icon: GitBranch, status: hasProject ? 'Private drafts & review' : 'Select project' }} disabled={!hasProject} />
            {hasData && <>
              <NavButton {...navProps} item={{ id: 'lineage', label: 'Lineage', icon: Network, status: 'Analysis lineage' }} />
              <NavButton {...navProps} item={{ id: 'publication', label: 'Figure Gallery', icon: Images, status: 'Saved figures' }} />
              <NavButton {...navProps} item={{ id: 'validation', label: 'Validation', icon: ListChecks }} />
            </>}
          </NavSection>
          <NavSection id="advanced" label="Advanced" active={ADVANCED_IDS.includes(activeTab)} open={!closedGroups.has('advanced') || ADVANCED_IDS.includes(activeTab)} onToggle={() => toggleGroup('advanced', ADVANCED_IDS.includes(activeTab))}>
            <NavButton {...navProps} item={{ id: 'agent-notebook', label: 'Agent activity', icon: NotebookPen, status: deploymentPolicy.demoMode ? 'Unavailable in public demo' : hasProject ? 'Agent work by step' : 'Select project' }} disabled={!hasProject || deploymentPolicy.demoMode === true} />
            <NavButton {...navProps} item={{ id: 'expert-r', label: 'R console', icon: SquareTerminal, status: deploymentPolicy.expertREnabled ? 'Available' : deploymentPolicy.demoMode ? 'Unavailable in public demo' : 'R setup & availability' }} disabled={!hasProject || deploymentPolicy.demoMode === true || deploymentPolicy.expertRStatus?.state === 'demo-disabled'} />
          </NavSection>
          <NavSection id="settings" label="Project settings" active={SETTINGS_IDS.includes(activeTab)} open={!closedGroups.has('settings') || SETTINGS_IDS.includes(activeTab)} onToggle={() => toggleGroup('settings', SETTINGS_IDS.includes(activeTab))}>
            <NavButton {...navProps} item={{ id: 'team', label: 'Collaborators', icon: Users, status: hasProject ? 'Project access' : 'Select project' }} disabled={!hasProject} />
            <NavButton {...navProps} item={{ id: 'agents', label: 'Agent access', icon: Bot, status: deploymentPolicy.demoMode ? 'Unavailable in public demo' : hasProject ? 'Delegated AI agents' : 'Select project' }} disabled={!hasProject || deploymentPolicy.demoMode === true} />
          </NavSection>
        </div>
        {isPhone && user && <div className="shrink-0 border-t border-border p-2 space-y-1">
          <p className="truncate px-3 py-1 text-xs text-textMuted" title={user.email}>{user.email || 'Account'}</p>
          <NavButton {...navProps} item={{ id: 'compute', label: 'Compute', icon: Cpu }} />
          <NavButton {...navProps} item={{ id: 'account', label: 'Account security', icon: UserRound }} />
          <button type="button" onClick={() => setTheme?.(theme === 'dark' ? 'light' : 'dark')} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-sm text-textMuted hover:bg-black/5">
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            {theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          </button>
          <button type="button" onClick={onLogout} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-sm text-textMuted hover:bg-danger/10 hover:text-danger"><LogOut size={18} />Log out</button>
        </div>}
        </div>
      </aside>
    </div>
  );
}
