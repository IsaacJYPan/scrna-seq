import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Layers,
} from 'lucide-react';
import PipelineCatalog from '../components/PipelineCatalog';
import ExecutablePipelines from '../components/ExecutablePipelines';
import WorkflowLibrary from '../components/WorkflowLibrary';
import { SeuratPipelinePanel } from '../components/SeuratPipelinePanel';
import {
  DEFAULT_PIPELINE_ID,
  getDefaultPipelineManifest,
  resolvePipelineManifest,
  validatePipelineManifest,
} from '../pipelines/pipelineRegistry';
import PageHeader from '../components/PageHeader';
import RefreshButton from '../components/RefreshButton';
import { PageTabs, TabPanel } from '../components/PageTabs';
import { parseErrorMessage } from '../components/analysisRunDisplay';

function selectedObjectForProject(currentWs, activeProjectId, datasetInfo) {
  const selectedIds = currentWs?.selectedObjectIds || [];
  return (currentWs?.objects || []).find(object => object.projectId === activeProjectId && selectedIds.includes(object.id))
    || (datasetInfo?.projectId === activeProjectId ? datasetInfo : null);
}

function builtInDefinition(projectId) {
  const manifest = getDefaultPipelineManifest();
  return {
    id: DEFAULT_PIPELINE_ID,
    manifestId: DEFAULT_PIPELINE_ID,
    projectId: projectId || null,
    visibility: 'builtin',
    builtin: true,
    name: manifest.name,
    manifest,
  };
}

function normalizeDefinition(definition, projectId) {
  if (!definition || typeof definition !== 'object' || typeof definition.id !== 'string') return null;
  if (definition.id === DEFAULT_PIPELINE_ID) return builtInDefinition(projectId);
  if (definition.visibility !== 'platform' || definition.projectId !== null) return null;
  try {
    const manifest = validatePipelineManifest(definition.manifest);
    if (definition.manifestId !== manifest.id || definition.name !== manifest.name) return null;
    return { ...definition, manifest };
  } catch {
    return null;
  }
}

function normalizeDefinitionList(rawDefinitions, projectId) {
  const source = Array.isArray(rawDefinitions) ? rawDefinitions : [];
  const definitions = source.map(definition => normalizeDefinition(definition, projectId)).filter(Boolean);
  const unique = [];
  const ids = new Set();
  for (const definition of definitions) {
    if (!ids.has(definition.id)) {
      ids.add(definition.id);
      unique.push(definition);
    }
  }
  if (!ids.has(DEFAULT_PIPELINE_ID)) unique.unshift(builtInDefinition(projectId));
  return { definitions: unique, rejectedCount: source.length - definitions.length };
}

function normalizeSelection(rawSelection, definitions, projectId) {
  const requestedId = typeof rawSelection?.pipelineId === 'string' ? rawSelection.pipelineId : DEFAULT_PIPELINE_ID;
  const definition = definitions.find(item => item.id === requestedId) || builtInDefinition(projectId);
  return {
    projectId,
    pipelineId: definition.id,
    definition,
    selectionUnavailable: rawSelection?.selectionUnavailable === true || definition.id !== requestedId,
    updatedAt: rawSelection?.updatedAt || null,
  };
}

export default function PipelineManager({
  currentWs,
  datasetInfo,
  updateActiveWorkspace,
  onSelectAnalysisObject,
  setActiveTab,
  onAddDataset,
  importRequest,
  activePipeline,
  onPipelineSelectionChanged,
  onOpenWorkflow,
  deploymentPolicy = {},
  userEmail,
  userId,
  unsavedLiveChanges = false,
  onExpertRSubmitted,
  pipelineState = null,
}) {
  const activeProjectId = currentWs?.selectedProjectId || datasetInfo?.projectId || currentWs?.projects?.[0]?.id || null;
  const activeProject = (currentWs?.projects || []).find(project => project.id === activeProjectId) || null;
  const canWriteProject = ['owner', 'admin', 'analyst'].includes(activeProject?.role);
  const selectedObject = selectedObjectForProject(currentWs, activeProjectId, datasetInfo);

  const [definitions, setDefinitions] = useState([]);
  const [selection, setSelection] = useState(null);
  const [loading, setLoading] = useState(false);
  const [selectingId, setSelectingId] = useState(null);
  const [error, setError] = useState(null);
  const [registryWarning, setRegistryWarning] = useState(null);
  const [section, setSection] = useState('run');

  useEffect(() => {
    if (importRequest) setSection('run');
  }, [importRequest]);

  const mountedRef = useRef(true);
  const projectRef = useRef(activeProjectId);
  const definitionsRef = useRef(definitions);
  const selectionChangedRef = useRef(onPipelineSelectionChanged);
  const pipelineOperationSequenceRef = useRef(0);
  projectRef.current = activeProjectId;
  definitionsRef.current = definitions;
  selectionChangedRef.current = onPipelineSelectionChanged;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pipelineOperationSequenceRef.current += 1;
    };
  }, []);

  const manifest = useMemo(() => {
    const candidate = selection?.projectId === activeProjectId
      ? selection.definition?.manifest
      : (!activeProjectId ? activePipeline : null);
    try {
      return resolvePipelineManifest(candidate || getDefaultPipelineManifest());
    } catch {
      return resolvePipelineManifest(getDefaultPipelineManifest());
    }
  }, [activePipeline, activeProjectId, selection]);
  const selectedPipelineId = selection?.projectId === activeProjectId
    ? selection.pipelineId
    : DEFAULT_PIPELINE_ID;

  const loadPipelines = useCallback(async (projectId = projectRef.current) => {
    const sequence = ++pipelineOperationSequenceRef.current;
    setSelectingId(null);
    if (!projectId) {
      if (mountedRef.current) {
        setDefinitions([]);
        setSelection(null);
        setLoading(false);
        setError(null);
        setRegistryWarning(null);
      }
      return null;
    }
    const api = window.electronAPI || {};
    if (!api.listProjectPipelineDefinitions || !api.getProjectPipelineSelection) {
      if (mountedRef.current && projectId === projectRef.current) {
        setLoading(false);
        setError('Pipelines are temporarily unavailable.');
      }
      return null;
    }
    setLoading(true);
    setError(null);
    setRegistryWarning(null);
    try {
      const [rawDefinitions, rawSelection] = await Promise.all([
        api.listProjectPipelineDefinitions(projectId),
        api.getProjectPipelineSelection(projectId),
      ]);
      if (!mountedRef.current || sequence !== pipelineOperationSequenceRef.current || projectId !== projectRef.current) return null;
      const normalized = normalizeDefinitionList(rawDefinitions, projectId);
      const nextSelection = normalizeSelection(rawSelection, normalized.definitions, projectId);
      setDefinitions(normalized.definitions);
      setSelection(nextSelection);
      definitionsRef.current = normalized.definitions;
      selectionChangedRef.current?.(nextSelection.definition.manifest);
      if (normalized.rejectedCount > 0) {
        setRegistryWarning('One or more invalid registry entries were ignored by the browser.');
      } else if (nextSelection.selectionUnavailable) {
        setRegistryWarning('Your previous workflow is no longer available. The standard workflow is active instead.');
      }
      return { definitions: normalized.definitions, selection: nextSelection };
    } catch (requestError) {
      if (!mountedRef.current || sequence !== pipelineOperationSequenceRef.current || projectId !== projectRef.current) return null;
      setError(parseErrorMessage(requestError));
      return null;
    } finally {
      if (mountedRef.current && sequence === pipelineOperationSequenceRef.current && projectId === projectRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setDefinitions([]);
    setSelection(null);
    setSection('run');
    setSelectingId(null);
    setError(null);
    setRegistryWarning(null);
    selectionChangedRef.current?.(getDefaultPipelineManifest());
    loadPipelines(activeProjectId);
  }, [activeProjectId, loadPipelines]);

  const [refreshToken, setRefreshToken] = useState(0);
  const refreshAll = () => {
    loadPipelines(projectRef.current);
    setRefreshToken(token => token + 1);
  };

  const selectPipeline = async (pipelineId) => {
    const projectId = projectRef.current;
    if (!projectId || !pipelineId) return;
    const api = window.electronAPI || {};
    if (!api.setProjectPipelineSelection) {
      setError('Workflow selection is temporarily unavailable.');
      return;
    }
    const sequence = ++pipelineOperationSequenceRef.current;
    setLoading(false);
    setSelectingId(pipelineId);
    setError(null);
    try {
      const rawSelection = await api.setProjectPipelineSelection(projectId, pipelineId);
      if (!mountedRef.current || sequence !== pipelineOperationSequenceRef.current || projectId !== projectRef.current) return;
      const nextSelection = normalizeSelection(rawSelection, definitionsRef.current, projectId);
      if (nextSelection.pipelineId !== pipelineId) {
        throw new Error('The selected registry entry is no longer available.');
      }
      setSelection(nextSelection);
      setRegistryWarning(nextSelection.selectionUnavailable
        ? 'Your requested workflow is no longer available. The standard workflow is active instead.'
        : null);
      selectionChangedRef.current?.(nextSelection.definition.manifest);
    } catch (requestError) {
      if (mountedRef.current && sequence === pipelineOperationSequenceRef.current && projectId === projectRef.current) {
        setError(parseErrorMessage(requestError));
      }
    } finally {
      if (mountedRef.current && sequence === pipelineOperationSequenceRef.current && projectId === projectRef.current) {
        setSelectingId(null);
      }
    }
  };


  const hasSeuratPanel = manifest.id === DEFAULT_PIPELINE_ID;
  const sectionTabs = [
    ...(hasSeuratPanel ? [{ id: 'run', label: 'Data & analysis' }] : []),
    { id: 'catalog', label: 'Choose a pipeline' },
    { id: 'imported', label: 'Imported pipelines' },
  ];
  // Workflow files and R pipeline files used to be separate tabs.
  const requestedSection = section === 'workflows' || section === 'r-pipelines' ? 'imported' : section;
  const activeSection = sectionTabs.some(tab => tab.id === requestedSection) ? requestedSection : sectionTabs[0].id;

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="page-column space-y-6">
        <PageHeader title="Pipelines" icon={Layers} titleAction={<RefreshButton onClick={refreshAll} disabled={loading || Boolean(selectingId)} loading={loading} />} />

        {!activeProjectId ? (
          <div className="empty-note">
            <p className="font-semibold text-text">Select a project</p>
            <p className="mt-1 text-sm text-textMuted">A project is required to choose an approved workflow.</p>
          </div>
        ) : (
          <>
            {error && (
              <div className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger" role="alert">
                <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Workflow selection unavailable</div>
                <p className="mt-1 text-sm">{error}</p>
                <button type="button" onClick={() => loadPipelines(activeProjectId)} className="mt-3 text-sm font-bold underline">Retry</button>
              </div>
            )}
            {registryWarning && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200" role="status">
                <div className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> Workflow selection changed</div>
                <p className="mt-1">{registryWarning}</p>
              </div>
            )}

            {/* One tool at a time: running the built-in workflow, choosing the
                active pipeline, and installing workflow or R pipeline files were
                one long scroll with the run action buried mid-page. */}
            <PageTabs label="Pipeline tools" idPrefix="pipelines" selected={activeSection} onSelect={setSection} tabs={sectionTabs} />
            {hasSeuratPanel && <TabPanel idPrefix="pipelines" id="run" selected={activeSection}>
              <SeuratPipelinePanel
                key={`seurat:${activeProjectId}`}
                importRequest={importRequest}
                refreshToken={refreshToken}
                activeProjectId={activeProjectId}
                selectedObject={selectedObject}
                currentWs={currentWs}
                updateActiveWorkspace={updateActiveWorkspace}
                onSelectAnalysisObject={onSelectAnalysisObject}
                setActiveTab={setActiveTab}
                onAddDataset={onAddDataset}
                datasetUploadsEnabled={deploymentPolicy.datasetUploadsEnabled !== false}
                canWriteProject={canWriteProject}
                userId={userId}
                pipelineState={pipelineState}
              />
            </TabPanel>}
            <TabPanel idPrefix="pipelines" id="catalog" selected={activeSection}>
              <PipelineCatalog
                key={activeProjectId}
                definitions={definitions}
                selectedId={selectedPipelineId}
                selectingId={selectingId}
                loading={loading}
                onSelect={selectPipeline}
                onOpen={() => manifest.id === DEFAULT_PIPELINE_ID
                  ? setSection('run')
                  : setActiveTab(manifest.tabs[0]?.routeId || 'workspace')}
              />
            </TabPanel>
            <TabPanel idPrefix="pipelines" id="imported" selected={activeSection}>
              <div className="space-y-6">
              {deploymentPolicy.expertREnabled !== true && (
                <p className="text-sm text-textMuted">
                  {deploymentPolicy.demoMode
                    ? 'The public demo runs built-in pipelines only. You can still import, install and export files here.'
                    : 'Running imported workflows and R pipelines needs the R console, which is off on this server. You can still import, install and export files here.'}
                </p>
              )}
              <WorkflowLibrary key={`workflow:${userEmail}:${activeProjectId}`}
                userEmail={userEmail} projectId={activeProjectId} selectedObject={selectedObject}
                runtimeProfileId={deploymentPolicy.expertRProfile?.id}
                consoleEnabled={deploymentPolicy.expertREnabled === true} showConsoleNote={false}
                enabled={deploymentPolicy.expertREnabled === true && canWriteProject && Number(selectedObject?.ownerUserId) === Number(userId)}
                unsavedLiveChanges={unsavedLiveChanges} onOpen={onOpenWorkflow} />
              <ExecutablePipelines
                key={`${userEmail}:${activeProjectId}`}
                userEmail={userEmail}
                userId={userId}
                projectId={activeProjectId}
                selectedObject={selectedObject}
                canWriteProject={canWriteProject}
                deploymentPolicy={deploymentPolicy}
                unsavedLiveChanges={unsavedLiveChanges}
                onSubmitted={onExpertRSubmitted}
                setActiveTab={setActiveTab}
                showConsoleNote={false}
              />
              </div>
            </TabPanel>
          </>
        )}

      </div>
    </div>
  );
}
