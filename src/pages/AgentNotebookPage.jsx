import React from 'react';
import { NotebookPen } from 'lucide-react';
import PageHeader from '../components/PageHeader';
import AgentNotebook from '../components/AgentNotebook';

// The project's agent notebook as its own destination.
export default function AgentNotebookPage({ currentWs, theme, setActiveTab, isActive }) {
  const projectId = currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  const project = currentWs?.projects?.find((p) => p.id === projectId) || null;
  return (
    <div className="page-scroll custom-scrollbar">
      <div className="page-column space-y-6">
        <PageHeader title="Agent activity" icon={NotebookPen} className="border-b border-border pb-5"
          description={<>What AI agents did in <span className="font-bold text-text" title={project?.name}>{project?.name ? (project.name.length > 40 ? `${project.name.slice(0, 39).trimEnd()}…` : project.name) : 'this project'}</span>, step by step.</>} />
        {projectId
          ? <AgentNotebook key={projectId} projectId={projectId} role={project?.role || null} theme={theme} onOpenTab={setActiveTab} active={isActive} />
          : <p className="text-sm text-textMuted">Select a project first.</p>}
      </div>
    </div>
  );
}
