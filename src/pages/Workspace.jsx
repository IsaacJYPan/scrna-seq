import WorkbenchOverview from '../components/WorkbenchOverview';
import DetailsPopover from '../components/DetailsPopover';
import React, { useEffect, useRef, useState } from 'react';
import {
  FileUp,
  CheckCircle,
  LayoutGrid,
  Edit2,
  X,
  Search,
  Scissors,
  Trash2,
  MoreVertical,
} from 'lucide-react';
import { publicErrorMessage, responseError } from '../publicError';
import LoadModal, { isLiveLoadResult } from '../components/LoadModal';
import AiAuthorshipBadge from '../components/AiAuthorshipBadge';
import { holdsOnlyFiles, latestVersions } from './latestVersions';
import HiddenDatasets from '../components/HiddenDatasets';
import { mapBackendAnalysisObject } from '../backendWorkspaceModel';
import { formatDay } from '../dates';

function boundedDemoSetting(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(parsed)));
}

const PROJECT_WRITE_ROLES = new Set(['owner', 'admin', 'analyst']);


// ── Main Workspace ─────────────────────────────────────────────────

export default function Workspace({
  callApi: _callApi,
  datasetInfo: _datasetInfo,
  setDataVersion,
  openProvenance: _openProvenance,
  currentWs,
  updateActiveWorkspace,
  workspaces: _workspaces,
  setWorkspaces: _setWorkspaces,
  activeWsIndex: _activeWsIndex,
  setActiveWsIndex: _setActiveWsIndex,
  resetPipelineAfterSubset: _resetPipelineAfterSubset,
  setActiveTab,
  addDatasetRequest = 0,
  userEmail: _userEmail,
  userId,
  backendModelStatus,
  onSelectProject,
  onCreateProject,
  onRenameProject,
  onCreateAnalysisObjectForLoad,
  onAnalysisObjectLoaded,
  onAnalysisObjectLoadFailed,
  onSelectAnalysisObject,
  pipelineState,
  deploymentPolicy = {},
}) {
  const selectedObjects = currentWs.objects.filter(obj => currentWs.selectedObjectIds?.includes(obj.id));
  const [showLoadModal, setShowLoadModal] = useState(false);
  const handledAddRequest = useRef(addDatasetRequest);
  useEffect(() => {
    if (addDatasetRequest === handledAddRequest.current) return;
    handledAddRequest.current = addDatasetRequest;
    setShowLoadModal(true);
  }, [addDatasetRequest]);
  const [loadingId, setLoadingId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [objectActionError, setObjectActionError] = useState('');
  const [editName, setEditName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [hideOffer, setHideOffer] = useState(null);
  const [hiddenRefresh, setHiddenRefresh] = useState(0);
  const [loadError, setLoadError] = useState(null);

  // Projects come from the backend. The selected project ID may be cached as a
  // UI preference, but the project list itself is not localStorage truth.
  const defaultProjectId = currentWs.selectedProjectId || currentWs.projects?.[0]?.id || null;
  const [activeProjectId, setActiveProjectId] = useState(defaultProjectId);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [renameDraft, setRenameDraft] = useState(null);
  const [renameError, setRenameError] = useState('');
  const [isRenamingProject, setIsRenamingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  // Focus returns to the button that opened the name form when it closes.
  const restoreHeaderFocus = useRef('');
  const newProjectButton = useRef(null);
  const renameProjectButton = useRef(null);
  const createProjectInFlightRef = useRef(false);
  const [isSubmittingProject, setIsSubmittingProject] = useState(false);
  const [createProjectError, setCreateProjectError] = useState('');
  const analysisCardsRef = useRef(new Map());
  const analysisHeadingRef = useRef(null);
  const deleteFocusRef = useRef(null);

  React.useLayoutEffect(() => {
    const pending = deleteFocusRef.current;
    if (!pending || currentWs.objects.some(object => object.id === pending.deleted)) return;
    deleteFocusRef.current = null;
    (analysisCardsRef.current.get(pending.next) || analysisHeadingRef.current)?.focus();
  }, [currentWs.objects]);

  // Sync active project if workspace changes
  React.useEffect(() => {
    setActiveProjectId(defaultProjectId);
  }, [defaultProjectId]);

  const handleProjectSelect = async (projId) => {
    setActiveProjectId(projId);
    await onSelectProject?.(projId);
  };

  const activeProjectObjects = activeProjectId
    ? currentWs.objects.filter(o => o.projectId === activeProjectId)
    : [];
  // Each line of work is listed once, at its latest version; earlier
  // versions are in Runs & Results.
  const listedObjects = latestVersions(activeProjectObjects, currentWs.selectedObjectIds || []);
  const earlierVersionCount = activeProjectObjects.filter(object => !listedObjects.includes(object) && !holdsOnlyFiles(object)).length;

  // Uploaded 10x files are not datasets until a workflow runs on them. Name
  // them in the empty state so an upload does not look lost.
  const [pendingUploads, setPendingUploads] = useState([]);
  const hasProjectObjects = activeProjectObjects.length > 0;
  React.useEffect(() => {
    setPendingUploads([]);
    const listDatasets = window.electronAPI?.listDatasets;
    if (!activeProjectId || hasProjectObjects || !listDatasets) return undefined;
    let current = true;
    Promise.resolve(listDatasets(activeProjectId)).then(rows => {
      if (current && Array.isArray(rows)) setPendingUploads(rows.filter(row => row?.fileType === 'tenx_h5'));
    }).catch(() => {});
    return () => { current = false; };
  }, [activeProjectId, hasProjectObjects]);

  // Called when any load option completes successfully
  const handleLoaded = (data, suggestedName, analysisObject) => {
    if (!analysisObject?.id) {
      setLoadingId(null);
      return;
    }
    setLoadError(null);
    let baseName = suggestedName || 'Dataset';
    let finalName = baseName;
    let counter = 1;
    const existingNames = currentWs.objects.filter(o => o.projectId === activeProjectId).map(o => o.name);
    while (existingNames.includes(finalName)) {
      finalName = `${baseName} (${counter})`;
      counter++;
    }

    const namedAnalysisObject = { ...analysisObject, displayName: analysisObject.displayName || finalName };
    onAnalysisObjectLoaded?.(activeProjectId, namedAnalysisObject, data.result);

    setDataVersion(v => v + 1);
    setShowLoadModal(false);
  };

  const handleLoadFailed = (analysisObject) => {
    if (!analysisObject?.id) return;
    onAnalysisObjectLoadFailed?.(activeProjectId, analysisObject);
  };

  const selectObject = (id) => {
    const obj = currentWs.objects.find(o => o.id === id);
    if (!obj) return;
    onSelectAnalysisObject?.(obj.projectId, id);
  };

  const dropObjects = (ids) => {
    const gone = new Set(ids);
    updateActiveWorkspace({
      objects: currentWs.objects.filter(o => !gone.has(o.id)),
      selectedObjectIds: (currentWs.selectedObjectIds || []).filter(id => !gone.has(id)),
    });
  };

  // A record that never received data is deleted. One that holds data,
  // results or history cannot be, because runs and saved versions refer to
  // it; the person is offered to hide it from the list instead.
  const removeObject = (obj) => {
    setObjectActionError('');
    setHideOffer(null);
    const api = window.electronAPI || {};
    if (!api.discardEmptyProjectAnalysisObject) return;
    api.discardEmptyProjectAnalysisObject(obj.projectId, obj.id)
      .then(() => dropObjects([obj.id]))
      .catch(error => {
        if (error?.code === 'ANALYSIS_OBJECT_IN_USE' && api.setProjectAnalysisObjectHidden) setHideOffer(obj);
        else setObjectActionError(publicErrorMessage(error, `"${obj.name}" could not be removed.`));
      });
  };

  const hideObject = (obj) => {
    setHideOffer(null);
    window.electronAPI.setProjectAnalysisObjectHidden(obj.projectId, obj.id, true)
      .then((result) => {
        dropObjects(result?.affectedIds || [obj.id]);
        setHiddenRefresh((n) => n + 1);
      })
      .catch(error => setObjectActionError(publicErrorMessage(error, `"${obj.name}" could not be hidden.`)));
  };

  // Datasets shown again come back into the list without reloading the page.
  const restoreObjects = async (ids) => {
    const wanted = new Set(ids);
    const all = await window.electronAPI.listProjectAnalysisObjects(activeProjectId);
    const known = new Set(currentWs.objects.map(o => o.id));
    const back = all.filter(o => wanted.has(o.id) && !known.has(o.id)).map(mapBackendAnalysisObject);
    if (back.length) updateActiveWorkspace({ objects: [...currentWs.objects, ...back] });
  };

  const handleRenameObject = (e, objId, currentName) => {
    e.stopPropagation();
    setEditingId(objId);
    setEditName(currentName);
  };

  const saveRename = (e, objId) => {
    e.stopPropagation();
    const trimmed = editName.trim();
    const target = currentWs.objects.find(o => o.id === objId);
    if (target?.isBackendAnalysisObject) {
      setEditingId(null);
      if (!trimmed || trimmed === target.name) return;
      const api = window.electronAPI || {};
      if (!api.renameProjectAnalysisObject) return;
      api.renameProjectAnalysisObject(target.projectId, objId, trimmed)
        .then(() => updateActiveWorkspace({
          objects: currentWs.objects.map(o => o.id === objId ? { ...o, name: trimmed } : o),
        }))
        .catch(error => setObjectActionError(error?.message || 'The name could not be saved.'));
      return;
    }
    if (trimmed) {
      const obj = target;
      if (obj) {
        const existingNames = currentWs.objects.filter(o => o.projectId === obj.projectId && o.id !== objId).map(o => o.name);
        if (existingNames.includes(trimmed)) {
          alert(`An object named "${trimmed}" already exists in this project.`);
          return;
        }
      }
      updateActiveWorkspace({
        objects: currentWs.objects.map(o => o.id === objId ? { ...o, name: trimmed } : o)
      });
    }
    setEditingId(null);
  };

  const handleDeleteObject = (objId) => {
    if (confirmDeleteId !== objId) {
      setConfirmDeleteId(objId);
      return;
    }
    const obj = currentWs.objects.find(o => o.id === objId);
    if (obj?.parentObjId) {
      // It's a subset: don't delete from disk, just remove from workspace UI
      // If we *really* wanted to delete subset files we could do that here,
      // but right now subsets exist inside the parent's vault file.
    }
    setConfirmDeleteId(null);

    // 2. App State update
    const remainingObjects = currentWs.objects.filter(o => o.id !== objId);
    deleteFocusRef.current = { deleted: objId, next: remainingObjects.find(object => object.projectId === activeProjectId)?.id };
    const wasSelected = currentWs.selectedObjectIds?.includes(objId);
    const newSelected = wasSelected
      ? remainingObjects.length > 0 ? [remainingObjects[0].id] : []
      : (currentWs.selectedObjectIds || []).filter(id => id !== objId);
    
    updateActiveWorkspace({
      objects: remainingObjects,
      selectedObjectIds: newSelected,
    });

    // 3. LocalStorage cleanup (Tab parameters + Pipeline state)
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.includes(`_${objId}`) || k.endsWith(`_${objId}`))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  };

  // ── Project Management ──────────────────────────────────────────

  const projectNameTaken = (name, exceptId = null) => {
    const wanted = String(name || '').trim().toLowerCase();
    return !!wanted && (currentWs.projects || []).some(project => project.id !== exceptId && String(project.name || '').trim().toLowerCase() === wanted);
  };

  const handleCreateProject = async () => {
    if (createProjectInFlightRef.current || !newProjectName.trim() || newProjectName.trim().length > 100 || newNameTaken) return;
    createProjectInFlightRef.current = true;
    setIsSubmittingProject(true);
    setCreateProjectError('');
    try {
      const project = await onCreateProject?.({ name: newProjectName.trim(), description: '' });
      if (project?.id) setActiveProjectId(project.id);
      setNewProjectName('');
      restoreHeaderFocus.current = 'new';
      setIsCreatingProject(false);
    } catch (err) {
      setCreateProjectError(publicErrorMessage(err, 'The project could not be created. Please try again.'));
    } finally {
      createProjectInFlightRef.current = false;
      setIsSubmittingProject(false);
    }
  };

  const handleRenameProject = async () => {
    const name = String(renameDraft || '').trim();
    if (isRenamingProject || !activeProject || !name || name.length > 100 || renameTaken) return;
    if (name === activeProject.name) { restoreHeaderFocus.current = 'rename'; setRenameDraft(null); return; }
    setIsRenamingProject(true);
    setRenameError('');
    try {
      await onRenameProject(activeProject.id, name);
      restoreHeaderFocus.current = 'rename'; setRenameDraft(null);
    } catch (err) {
      setRenameError(publicErrorMessage(err, 'The project could not be renamed. Please try again.'));
    } finally {
      setIsRenamingProject(false);
    }
  };

  const handleChangeObjectProject = (objId, newProjectId) => {
    
    let newSelected = currentWs.selectedObjectIds || [];
    if (newSelected.includes(objId)) {
      const remainingInCurrent = currentWs.objects.filter(o => o.projectId === activeProjectId && o.id !== objId);
      newSelected = remainingInCurrent.length > 0 ? [remainingInCurrent[remainingInCurrent.length - 1].id] : [];
    }

    updateActiveWorkspace({
      objects: currentWs.objects.map(o => o.id === objId ? { ...o, projectId: newProjectId } : o),
      selectedObjectIds: newSelected
    });
  };

  // ────────────────────────────────────────────────────────────────

  const activeSelectedObjects = selectedObjects.filter(obj => !activeProjectId || obj.projectId === activeProjectId);
  const activeCount = activeSelectedObjects.length;
  const displayObject = activeSelectedObjects[0] || null;
  const selectedObject = displayObject;
  const activeProject = currentWs.projects?.find(project => project.id === activeProjectId) || null;
  const newNameTaken = projectNameTaken(newProjectName);
  const renameTaken = renameDraft !== null && projectNameTaken(renameDraft, activeProject?.id);
  const canWriteProject = PROJECT_WRITE_ROLES.has(activeProject?.role);
  const canRenameActiveProject = !!onRenameProject && !!activeProject && (!activeProject.role || ['owner', 'admin'].includes(activeProject.role));
  const isPbmcDemoObject = selectedObject?.source === 'pbmc3k_demo' && selectedObject?.metadata?.curatedDemo !== true;
  // null = not known yet. R reports whether the demo's data is installed;
  // reloading is offered only when it can work.
  const [pbmcDemoInstalled, setPbmcDemoInstalled] = useState(null);
  useEffect(() => {
    if (!isPbmcDemoObject) return undefined;
    let cancelled = false;
    Promise.resolve(window.electronAPI?.apiRequest?.('/health'))
      .then((health) => {
        const installed = health?.datasets?.pbmc3k;
        if (!cancelled && typeof installed === 'boolean') setPbmcDemoInstalled(installed);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isPbmcDemoObject]);
  const canReloadPbmcDemo = isPbmcDemoObject
    && pbmcDemoInstalled !== false
    && canWriteProject
    && (!selectedObject?.ownerUserId || Number(selectedObject.ownerUserId) === Number(userId));

  const reloadPbmcDemo = async () => {
    if (!selectedObject?.id || !canReloadPbmcDemo) return;
    const minCells = boundedDemoSetting(selectedObject.metadata?.minCells, 3, 1, 1000);
    const minFeatures = boundedDemoSetting(selectedObject.metadata?.minFeatures, 200, 1, 100000);
    setLoadError(null);
    setLoadingId('reload-demo');
    try {
      const data = await window.electronAPI.apiRequest(
        `/load-data?min_cells=${minCells}&min_features=${minFeatures}`,
        { headers: { 'X-Object-ID': selectedObject.id } }
      );
      if (data?.error) throw responseError(data);
      if (!isLiveLoadResult(data?.result)) {
        throw new Error('The R runtime returned an incomplete load summary.');
      }
      handleLoaded(data, selectedObject.name || 'PBMC_3k_Tutorial', {
        ...selectedObject,
        displayName: selectedObject.name || 'PBMC_3k_Tutorial',
      });
    } catch (error) {
      setLoadError(publicErrorMessage(error, 'The PBMC demo could not be opened. Please try again.'));
    } finally {
      setLoadingId(null);
    }
  };

  const nameFormOpen = isCreatingProject || renameDraft !== null;
  useEffect(() => {
    if (nameFormOpen || !restoreHeaderFocus.current) return;
    const target = restoreHeaderFocus.current === 'rename' ? renameProjectButton.current : newProjectButton.current;
    restoreHeaderFocus.current = '';
    target?.focus();
  }, [nameFormOpen]);
  // A closed name form starts empty next time, so old text is never saved by accident.
  const closeCreateProject = () => {
    setIsCreatingProject(false); setNewProjectName(''); setCreateProjectError('');
    restoreHeaderFocus.current = 'new';
  };
  const closeRename = () => {
    setRenameDraft(null); setRenameError('');
    restoreHeaderFocus.current = 'rename';
  };

  return (
    <div className="h-full w-full flex flex-col bg-background overflow-hidden">
      <div className="page-scroll flex-1 custom-scrollbar">
        <div className="page-column space-y-6">
          {/* Projects Navigation */}
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <h2 className="page-title">Projects</h2>
              {isCreatingProject ? (
                <div className="relative flex flex-wrap items-center justify-end gap-2">
                  <span className="text-sm font-medium text-text" aria-hidden="true">New project</span>
                  <input
                    type="text"
                    value={newProjectName}
                    onChange={e => setNewProjectName(e.target.value)}
                    placeholder="Project name"
                    aria-label="Project name"
                    maxLength={100}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && newProjectName.trim() && !newNameTaken) handleCreateProject();
                      if (e.key === 'Escape') closeCreateProject();
                    }}
                    className="bg-surface border border-border text-sm text-text px-3 py-1.5 rounded focus:outline-none focus:border-primary w-56"
                    autoFocus
                  />
                  <button onClick={handleCreateProject} disabled={!newProjectName.trim() || newNameTaken || isSubmittingProject} className="btn btn-primary text-xs px-3 py-1.5">{isSubmittingProject ? 'Creating…' : 'Create'}</button>
                  <button onClick={closeCreateProject} disabled={isSubmittingProject} aria-label="Cancel project creation" title="Cancel" className="text-textMuted hover:text-text px-2"><X size={14} /></button>
                  {createProjectError
                    ? <p role="alert" className="absolute right-0 top-full mt-1 text-right text-xs text-danger">{createProjectError}</p>
                    : <p className={`absolute right-0 top-full mt-1 whitespace-nowrap text-right text-xs ${newNameTaken || (newProjectName && !newProjectName.trim()) ? 'text-danger' : 'text-textMuted'}`}>{newNameTaken ? 'Another project already has this name.' : newProjectName && !newProjectName.trim() ? 'A name cannot be only spaces.' : newProjectName.length >= 80 ? `${newProjectName.length} of 100 characters` : !newProjectName ? 'Type a name, then press Create.' : ''}</p>}
                </div>
              ) : renameDraft !== null ? (
                <div className="relative flex flex-wrap items-center justify-end gap-2">
                  <span className="max-w-[16rem] truncate text-sm font-medium text-text" aria-hidden="true" title={activeProject?.name}>Rename “{activeProject?.name}” to</span>
                  <input
                    type="text"
                    value={renameDraft}
                    onChange={e => setRenameDraft(e.target.value)}
                    aria-label="New project name"
                    maxLength={100}
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleRenameProject();
                      if (e.key === 'Escape') closeRename();
                    }}
                    className="bg-surface border border-border text-sm text-text px-3 py-1.5 rounded focus:outline-none focus:border-primary w-64"
                    autoFocus
                  />
                  <button onClick={handleRenameProject} disabled={!renameDraft.trim() || renameTaken || isRenamingProject} className="btn btn-primary text-xs px-3 py-1.5">{isRenamingProject ? 'Saving…' : 'Save name'}</button>
                  <button onClick={closeRename} disabled={isRenamingProject} aria-label="Cancel rename" title="Cancel" className="text-textMuted hover:text-text px-2"><X size={14} /></button>
                  {renameError
                    ? <p role="alert" className="absolute right-0 top-full mt-1 text-right text-xs text-danger">{renameError}</p>
                    : <p className={`absolute right-0 top-full mt-1 whitespace-nowrap text-right text-xs ${renameTaken || (renameDraft && !renameDraft.trim()) ? 'text-danger' : 'text-textMuted'}`}>{renameTaken ? 'Another project already has this name.' : renameDraft && !renameDraft.trim() ? 'A name cannot be only spaces.' : renameDraft.length >= 80 ? `${renameDraft.length} of 100 characters` : ''}</p>}
                </div>
              ) : currentWs.projects?.length > 0 && (
                // With no projects, the empty state below holds the one create button.
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {canRenameActiveProject && <button ref={renameProjectButton} type="button" onClick={() => { setRenameDraft(activeProject.name); setRenameError(''); }} className="btn btn-secondary">
                    Rename project
                  </button>}
                  <button
                    ref={newProjectButton}
                    onClick={() => { setNewProjectName(''); setCreateProjectError(''); setIsCreatingProject(true); }}
                    className="btn btn-secondary"
                  >
                    New project
                  </button>
                </div>
              )}
            </div>

            {backendModelStatus?.error && (
              <div className="mb-4 rounded border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
                {publicErrorMessage(backendModelStatus.error, 'Project information is temporarily unavailable.')}
              </div>
            )}

            <div className="flex flex-wrap gap-2 pb-4 border-b border-border">
              {backendModelStatus?.projectsLoading ? (
                <div className="text-sm text-textMuted px-1 py-3">Loading projects...</div>
              ) : currentWs.projects?.length === 0 ? (
                <div className="flex w-full flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-textMuted">No projects yet. Create one to start adding datasets.</p>
                  {!isCreatingProject && <button onClick={() => setIsCreatingProject(true)} className="btn btn-primary">Create project</button>}
                </div>
              ) : currentWs.projects?.map(proj => {
                const isActive = activeProjectId === proj.id;
                const projObjects = latestVersions(currentWs.objects.filter(o => o.projectId === proj.id));

                return (
                  <button
                    type="button"
                    key={proj.id}
                    onClick={() => handleProjectSelect(proj.id)}
                    title={proj.name}
                    className={`flex items-center gap-3 px-4 py-2.5 rounded-lg border transition-colors min-w-0 max-w-full sm:max-w-[18rem] group text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      isActive ? 'bg-primary/10 border-primary text-primary shadow-sm' : 'bg-slate-800/50 border-slate-700/50 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                    }`}
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate font-bold text-sm" title={proj.name}>{proj.name}</span>
                      {proj.role && proj.role !== 'owner' && <span className="mt-0.5 self-start text-xs capitalize px-1.5 rounded-sm border border-primary/40 text-primary">{proj.role}</span>}
                    </div>

                    {projObjects.length > 0 && <span className="text-sm text-textMuted" aria-label={`${projObjects.length} datasets`}>{projObjects.length}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Objects List: nothing to list until a project exists. */}
          <div className="pt-2" hidden={!backendModelStatus?.projectsLoading && currentWs.projects?.length === 0}>
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
              <h3 ref={analysisHeadingRef} tabIndex={-1} className="text-lg font-bold text-text flex items-center gap-3">
                Datasets
                {listedObjects.length > 0 && <>{' '}<span className="ml-1 text-sm font-normal text-textMuted">{listedObjects.length}</span></>}
              </h3>
              {activeProjectObjects.length > 0 && <button
                onClick={() => setShowLoadModal(true)}
                disabled={!!loadingId || !activeProjectId || !canWriteProject}
                title={!canWriteProject && activeProjectId ? 'Your project role is read-only.' : undefined}
                className="btn btn-secondary flex items-center gap-2 text-sm"
              >
                <FileUp size={16} /> Add dataset
              </button>}
            </div>
            <div className="mb-5 space-y-4">
              <WorkbenchOverview
                activeProject={activeProject}
                selectedObject={selectedObject}
                activeProjectObjects={activeProjectObjects}
                pipelineState={pipelineState}
                setActiveTab={setActiveTab}
                setShowLoadModal={setShowLoadModal}
                onReloadPbmcDemo={canReloadPbmcDemo ? reloadPbmcDemo : undefined}
              />

              {loadError && (
                <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
                  {loadError}
                </div>
              )}

              {/* Stats Block */}
              {displayObject && (
                <div className="flex flex-wrap items-center justify-between gap-4" aria-label="Dataset summary">
                  <dl className="flex flex-wrap gap-x-8 gap-y-3">
                    {[
                      { label: 'Cells', value: displayObject.cells },
                      { label: 'Genes', value: displayObject.features },
                    ].filter((stat) => Number.isFinite(stat.value)).map((stat) => ({ ...stat, value: stat.value.toLocaleString() })).map(stat => <div key={stat.label}>
                      <dt className="text-xs text-textMuted">{stat.label}</dt>
                      <dd className="mt-1 text-xl font-semibold tabular-nums text-text">{stat.value}</dd>
                    </div>)}
                  </dl>
                  <DetailsPopover label="Dataset details">
                    {activeCount > 1 && <p className="mb-2">{activeCount} analyses selected. Counts describe the primary analysis.</p>}
                    <dl className="space-y-2">
                      {Number.isFinite(displayObject.density) && <div><dt className="text-textMuted">Counts that are not zero</dt><dd>{displayObject.density}%</dd></div>}
                      {currentWs.activeBranch && currentWs.activeBranch !== 'main' && <div><dt className="text-textMuted">Branch</dt><dd className="break-words">{currentWs.activeBranch}</dd></div>}
                    </dl>
                    <p className="mt-3 text-textMuted">Your live workspace is private. Share saved versions through Runs &amp; Results.</p>
                  </DetailsPopover>
                </div>
              )}
            </div>

            {objectActionError && <p className="mb-2 text-sm text-danger" role="alert">{objectActionError}</p>}
            {hideOffer && (
              <div role="alert" className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
                <p>
                  &ldquo;{hideOffer.name}&rdquo; holds data or results, so it cannot be deleted: runs and saved versions refer to it.
                  You can hide it, and the versions made from it, from this list instead. Nothing is lost, and you can show it again.
                </p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className="btn btn-secondary text-xs" onClick={() => hideObject(hideOffer)}>Hide it</button>
                  <button type="button" className="btn btn-ghost text-xs" onClick={() => setHideOffer(null)}>Cancel</button>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3">
              {!activeProjectId ? (
                <div className="empty-note">
                  <h4 className="font-semibold text-text">Select a project</h4>
                  <p className="mt-1 text-sm text-textMuted">
                    Select or create a project to list datasets.
                  </p>
                </div>
              ) : backendModelStatus?.objectsLoading ? (
                <div className="empty-note">
                  <h4 className="font-semibold text-text">Loading datasets</h4>
                  <p className="mt-1 text-sm text-textMuted">Loading dataset details.</p>
                </div>
              ) : activeProjectObjects.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-textMuted">
                    {pendingUploads.length > 0
                      ? <>Uploaded but not analyzed yet: <span className="font-medium text-text">{pendingUploads.map(row => row.originalFilename || row.id).join(', ')}</span>. Run the Seurat workflow on {pendingUploads.length === 1 ? 'it' : 'them'} to create a dataset you can open.</>
                      : canWriteProject
                        ? 'No datasets yet. Choose Add dataset to upload Cell Ranger .h5 files.'
                        : 'No datasets yet. Your project role is read-only; an owner, administrator, or analyst can add one.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {pendingUploads.length > 0 && canWriteProject && setActiveTab && (
                      <button onClick={() => setActiveTab('pipeline-manager')} className="btn btn-primary">Run Seurat workflow</button>
                    )}
                    <button
                      onClick={() => setShowLoadModal(true)}
                      disabled={!canWriteProject}
                      title={!canWriteProject ? 'Your project role is read-only.' : undefined}
                      className={`btn ${pendingUploads.length > 0 ? 'btn-secondary' : 'btn-primary'}`}
                    >
                      Add dataset
                    </button>
                  </div>
                </div>
              ) : listedObjects.map(obj => {
                const isSelected = currentWs.selectedObjectIds?.includes(obj.id);
                return (
                  <div
                    key={obj.id}
                    ref={element => { if (element) analysisCardsRef.current.set(obj.id, element); else analysisCardsRef.current.delete(obj.id); }}
                    onClick={() => selectObject(obj.id)}
                    onKeyDown={event => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        selectObject(obj.id);
                      }
                    }}
                    role="group"
                    aria-label={`Dataset ${obj.name}. Press Enter or Space to select.`}
                    tabIndex={0}
                    className={`p-4 sm:p-5 rounded-xl border transition-colors cursor-pointer group relative grid grid-cols-[40px_minmax(0,1fr)_44px] items-start gap-3 sm:flex sm:items-center sm:gap-5 ${
                      isSelected
                        ? 'bg-primary/5 border-primary shadow-lg'
                        : 'bg-surface border-border hover:border-slate-700'
                    }`}
                  >
                    {/* Icon */}
                    <div className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors flex-shrink-0 ${
                      isSelected ? 'bg-primary text-white' : 'bg-slate-800 text-slate-400'
                    }`}>
                      {obj.isSubset ? <Scissors size={18} /> : <LayoutGrid size={20} />}
                    </div>

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 group/edit min-h-6">
                        {editingId === obj.id ? (
                          <input
                            type="text" autoFocus
                            className="bg-background text-text px-2 py-0.5 rounded border border-primary text-sm font-bold w-full max-w-lg focus:outline-none"
                            value={editName}
                            onChange={e => setEditName(e.target.value)}
                            maxLength={obj.isBackendAnalysisObject ? 160 : 100}
                            aria-label="Name"
                            onBlur={e => saveRename(e, obj.id)}
                            onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
                            onClick={e => e.stopPropagation()}
                          />
                        ) : (
                          <>
                            <div className="text-sm font-bold text-text break-words" title={obj.name}>{obj.name}</div>
                            <AiAuthorshipBadge authorship={obj.aiAuthorship} />
                            {obj.agentTrial?.accepted && (
                              <span title={`You accepted trial ${obj.agentTrial.trialNumber} as the result of ${obj.agentTrial.studyName}`} className="text-xs font-semibold px-1.5 py-0.5 rounded border text-success bg-success/10 border-success/30">
                                Accepted result
                              </span>
                            )}
                            {obj.isSubset && (
                              <span className="text-xs font-semibold px-1.5 py-0.5 rounded border text-amber-400 bg-amber-500/10 border-amber-500/20">
                                subset
                              </span>
                            )}
                            {!obj.isBackendAnalysisObject && (
                              <button
                                onClick={e => handleRenameObject(e, obj.id, obj.name)}
                                className="text-textMuted hover:text-text opacity-0 group-hover/edit:opacity-100 group-focus-within/edit:opacity-100 focus-visible:opacity-100 transition-opacity"
                                title="Rename"
                              >
                                <Edit2 size={12} />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-0.5 flex-wrap">
                        {/* The summary above already shows the displayed dataset's size. */}
                        {(() => {
                          if (obj.id === displayObject?.id) return null;
                          const size = Number.isFinite(obj.cells) && Number.isFinite(obj.features)
                            ? `${obj.cells.toLocaleString()} ${obj.cells === 1 ? 'cell' : 'cells'} × ${obj.features.toLocaleString()} features`
                            : obj.metadata?.source === 'dataset' && obj.metadata?.scientific_output === false
                              ? (() => {
                                const files = Array.isArray(obj.metadata?.sampleDatasetIds) ? 'Input files' : 'Input file';
                                const used = activeProjectObjects.filter(other => other.parentObjId === obj.id).length;
                                return used > 0
                                  ? `${files} · used by ${used} ${used === 1 ? 'result' : 'results'}`
                                  : `${files} · not analyzed yet`;
                              })()
                              : '';
                          return size ? <>
                            <span className="text-xs text-primary font-medium">{size}</span>
                            <div className="w-1 h-1 rounded-full bg-slate-700"></div>
                          </> : null;
                        })()}
                        <span className="text-xs text-textMuted">
                          {formatDay(obj.timestamp)}
                        </span>
                        {obj.hasSavedVersion === false && obj.liveState !== 'attached'
                          && !(obj.metadata?.source === 'dataset' && obj.metadata?.scientific_output === false) && (
                          <span className="text-xs font-semibold px-1.5 py-0.5 rounded border text-textMuted bg-black/5 border-border">No data yet</span>
                        )}
                        {!(obj.metadata?.source === 'dataset' && obj.metadata?.scientific_output === false)
                          && !(obj.hasSavedVersion === false && obj.liveState !== 'attached') && <span className={`text-xs font-semibold px-1.5 py-0.5 rounded border ${
                          obj.liveState === 'attached'
                            ? 'text-success bg-success/10 border-success/30'
                            : 'text-amber-400 bg-amber-500/10 border-amber-500/30'
                        }`}>
                          {obj.liveState === 'attached' ? 'Open now' : 'Open saved version'}
                        </span>}
                      </div>
                    </div>

                    {/* Right side: active badge + menu */}
                    <div className="flex items-center gap-3 flex-shrink-0 relative">

                      {isSelected && listedObjects.length > 1 && (
                        <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 bg-primary/10 border border-primary/20 rounded-full text-xs font-semibold text-text shadow-sm">
                          <CheckCircle size={10} /> Selected
                        </div>
                      )}

                      {/* 3-dot Menu */}
                      <div onClick={e => e.stopPropagation()}>
                        <DetailsPopover
                          label={<><MoreVertical size={16} aria-hidden="true" /><span className="sr-only">Object options</span></>}
                          summaryClassName="flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-lg text-textMuted hover:bg-black/5 hover:text-text transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          preferredWidth={224}
                          panelClassName="!p-1.5"
                          onOpenChange={() => setConfirmDeleteId(null)}
                        >
                            <button
                              data-close-popover
                              onClick={() => {
                                selectObject(obj.id);
                                setActiveTab('inspect');
                              }}
                              className="min-h-11 w-full rounded-lg text-left px-3 py-2 text-sm text-text hover:bg-black/5 flex items-center gap-2"
                            >
                              <Search size={14} /> Inspect Data
                            </button>
                            {obj.isBackendAnalysisObject && canWriteProject && (
                              <button
                                data-close-popover
                                onClick={() => { setObjectActionError(''); setEditingId(obj.id); setEditName(obj.name); }}
                                className="min-h-11 w-full rounded-lg text-left px-3 py-2 text-sm text-text hover:bg-black/5 flex items-center gap-2"
                              >
                                <Edit2 size={14} /> Rename
                              </button>
                            )}
                            {obj.isBackendAnalysisObject && canWriteProject
                              && (!obj.ownerUserId || Number(obj.ownerUserId) === Number(userId)) && (
                              <button
                                data-close-popover
                                onClick={() => removeObject(obj)}
                                className="min-h-11 w-full rounded-lg text-left px-3 py-2 text-sm text-text hover:bg-black/5 flex items-center gap-2"
                                title="Deletes a dataset that holds no data. One that holds data can be hidden from the list instead."
                              >
                                <Trash2 size={14} /> Remove
                              </button>
                            )}
                            
                            {!obj.isBackendAnalysisObject && currentWs.projects?.length > 1 && (
                              <>
                                <div className="h-px bg-slate-700/50 my-1" />
                                <div className="px-3 py-1.5 text-xs font-medium text-slate-400">
                                  Move to Project
                                </div>
                                {currentWs.projects.map(p => (
                                  <button
                                    key={p.id}
                                    data-close-popover
                                    onClick={() => handleChangeObjectProject(obj.id, p.id)}
                                    className="min-h-11 w-full rounded-lg text-left px-3 py-2 text-sm text-textMuted hover:bg-black/5 hover:text-text flex items-center justify-between"
                                  >
                                    {p.name}
                                    {obj.projectId === p.id && <CheckCircle size={12} className="text-primary"/>}
                                  </button>
                                ))}
                              </>
                            )}

                            {!obj.isBackendAnalysisObject && (
                              <>
                                <div className="h-px bg-slate-700/50 my-1" />

                                {confirmDeleteId === obj.id ? (
                                  <div className="flex gap-1 px-2 py-1">
                                    <button
                                      data-close-popover
                                      onClick={() => handleDeleteObject(obj.id)}
                                      className="btn btn-primary flex-1 !bg-danger"
                                    >
                                      Confirm
                                    </button>
                                    <button
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="btn btn-secondary flex-1"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() => handleDeleteObject(obj.id)}
                                    className="min-h-11 w-full rounded-lg text-left px-3 py-2 text-sm text-danger hover:bg-danger/10 flex items-center gap-2"
                                  >
                                    <Trash2 size={14} /> Delete Object
                                  </button>
                                )}
                              </>
                            )}
                        </DetailsPopover>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {earlierVersionCount > 0 && !backendModelStatus?.objectsLoading && (
              <p className="mt-3 text-sm text-textMuted">
                {earlierVersionCount === 1 ? '1 earlier version is' : `${earlierVersionCount} earlier versions are`} kept in the history.{' '}
                {setActiveTab && <button type="button" className="font-medium text-primary hover:underline" onClick={() => setActiveTab('history')}>View history</button>}
              </p>
            )}
            {canWriteProject && <HiddenDatasets projectId={activeProjectId} refreshKey={hiddenRefresh} onShown={restoreObjects} />}
          </div>
        </div>
      </div>

      {/* Modals */}
      {showLoadModal && canWriteProject && (
        <LoadModal
          onClose={() => setShowLoadModal(false)}
          onLoaded={handleLoaded}
          loadingId={loadingId}
          setLoadingId={setLoadingId}
          activeProjectId={activeProjectId}
          onCreateAnalysisObjectForLoad={onCreateAnalysisObjectForLoad}
          onLoadFailed={handleLoadFailed}
          legacyLocalImportsEnabled={deploymentPolicy.legacyLocalImportsEnabled === true}
          onOpenPipelineManager={() => {
            setShowLoadModal(false);
            setActiveTab?.('pipeline-manager');
          }}
        />
      )}
    </div>
  );
}
