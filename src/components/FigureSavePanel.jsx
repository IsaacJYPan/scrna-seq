import React, { useState, useEffect, useRef, useCallback, useId } from 'react';
import {
  X, Image, Download, RefreshCw, ChevronDown, ChevronRight,
  Type, Palette, Settings2, Layers, Loader2, CheckCircle2, AlertCircle, Info
} from 'lucide-react';
import { publicErrorMessage, responseError } from '../publicError';
import { safeFigureFileName } from '../figureFileName';
import { plotTypeLabel } from '../figures/plotTypeLabels';
import { useFigureProject, parseTags, editorStateFromParams } from '../figures/FigureProjectContext';
import { SIZE_PRESETS, inToMm, presetSize, previewResolution, MIN_SIZE_IN, MAX_SIZE_IN } from '../figures/figureSizing';

// Plot types whose R renderer requires explicit features/genes. Mirrors the
// guards in r-backend/plumber.R build_pub_plot() (FeaturePlot/DotPlot/Heatmap/
// Violin stop() without features); UMAP renders from the embedding alone.
const FEATURE_REQUIRED_PLOT_TYPES = ['FeaturePlot', 'DotPlot', 'Heatmap', 'Violin'];

const PALETTES = [
  { name: 'Set2',    label: 'Set2 (Default)',    colors: ['#66c2a5','#fc8d62','#8da0cb','#e78ac3','#a6d854'] },
  { name: 'Set1',    label: 'Set1 (High Contrast)', colors: ['#e41a1c','#377eb8','#4daf4a','#984ea3','#ff7f00'] },
  { name: 'Paired',  label: 'Paired',             colors: ['#a6cee3','#1f78b4','#b2df8a','#33a02c','#fb9a99'] },
  { name: 'Dark2',   label: 'Dark2',              colors: ['#1b9e77','#d95f02','#7570b3','#e7298a','#66a61e'] },
  { name: 'Spectral',label: 'Spectral (Diverging)', colors: ['#d53e4f','#fc8d59','#fee08b','#e6f598','#3288bd'] },
  { name: 'npg',     label: 'NPG (Nature)',        colors: ['#e64b35','#4dbbd5','#00a087','#3c5488','#f39b7f'] },
  { name: 'nejm',    label: 'NEJM',               colors: ['#bc3c29','#0072b5','#e18727','#20854e','#7876b1'] },
  { name: 'lancet',  label: 'Lancet',             colors: ['#00468b','#ed0000','#42b540','#0099b4','#925e9f'] },
  { name: 'jama',    label: 'JAMA',               colors: ['#374e55','#df8f44','#00a1d5','#b24745','#79af97'] },
];

const LEGEND_POS = ['right', 'bottom', 'none', 'top', 'left'];

function CollapsibleSection({ title, icon: Icon, children, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border border-border/50 rounded-lg overflow-hidden mb-3">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-4 py-3 bg-surface/60 hover:bg-surface text-left transition-colors"
      >
        {Icon && <Icon size={14} className="text-primary shrink-0" />}
        <span className="text-xs font-medium text-text flex-1">{title}</span>
        {open ? <ChevronDown size={14} className="text-textMuted" /> : <ChevronRight size={14} className="text-textMuted" />}
      </button>
      {open && <div className="p-4 space-y-4">{children}</div>}
    </div>
  );
}

function SliderRow({ label, value, min, max, step = 0.1, onChange, hint }) {
  const inputId = useId();
  return (
    <div>
      <div className="flex justify-between items-center mb-1">
        <label htmlFor={inputId} className="text-xs text-textMuted font-medium">{label}</label>
        <span className="text-xs font-mono text-primary">{value}</span>
      </div>
      <input
        id={inputId} type="range" min={min} max={max} step={step} value={value}
        onChange={e => onChange(parseFloat(e.target.value))}
        className="w-full accent-primary"
      />
      {hint && <p className="text-xs text-slate-500 mt-0.5">{hint}</p>}
    </div>
  );
}

function FieldRow({ label, value, onChange, type = 'text', placeholder = '' }) {
  const inputId = useId();
  return (
    <div>
      <label htmlFor={inputId} className="block text-xs text-textMuted font-medium mb-1">{label}</label>
      <input
        id={inputId} type={type} value={value} placeholder={placeholder}
        onChange={e => onChange(type === 'number' ? parseFloat(e.target.value) : e.target.value)}
        className="w-full bg-background border border-border rounded px-3 py-1.5 text-sm text-text focus:outline-none focus:border-primary"
      />
    </div>
  );
}

export default function FigureSavePanel({
  isOpen,
  onClose,
  plotType,         // 'UMAP' | 'FeaturePlot' | 'DotPlot' | 'Heatmap' | 'Violin'
  baseParams = {},  // { features: [], groupBy: 'seurat_clusters', ... }
  userEmail = '',
  objectId = '',
  onSaved,          // callback(figureRecord)
  deploymentPolicy = {},
  initialParams = null, // saved figure params to restore when editing a figure
  revisionOf = null,    // figure id this save revises
  initialGallery = null, // { name, collection, tags } carried into a new version
}) {
  const serverFigureExportEnabled = deploymentPolicy.serverFigureExportEnabled === true;
  const figureProject = useFigureProject();
  // A figure drawn from a project analysis object is saved to that project's
  // shared gallery, linked to the object, so collaborators see it and its
  // history can be exported. Without a project, the private gallery remains.
  const canSaveToProject = Boolean(figureProject.projectId && figureProject.canWrite
    && /^ao_[0-9a-f]+$/.test(objectId || ''));
  const canSave = canSaveToProject || serverFigureExportEnabled;
  const initial = editorStateFromParams(initialParams || {});
  // Preview rendering is intentionally NOT gated by serverFigureExportEnabled —
  // only the server-file *export/save* is (see the Save button + proxy allowlist,
  // which permits /export-preview but blocks /export-figure). But a feature-plot
  // preview with no genes will always fail in R ("Features required for …"), which
  // the R proxy masks as a generic "R request failed." 502. Predict that case and
  // show a clear, actionable notice instead of round-tripping to a doomed render.
  const requiresFeatures = FEATURE_REQUIRED_PLOT_TYPES.includes(plotType);
  const hasFeatures = Array.isArray(baseParams.features) && baseParams.features.length > 0;
  const previewUnavailableReason = (requiresFeatures && !hasFeatures)
    ? `Add at least one gene to preview a ${plotTypeLabel(plotType).toLowerCase()}.`
    : null;
  // ── Label params ────────────────────────────────────────────────
  const [title, setTitle] = useState(initial.title);
  const [subtitle, setSubtitle] = useState(initial.subtitle);
  const [xLabel, setXLabel] = useState(initial.xLabel);
  const [yLabel, setYLabel] = useState(initial.yLabel);

  // ── Appearance ──────────────────────────────────────────────────
  const [ptSize, setPtSize] = useState(initial.ptSize);
  const [alpha, setAlpha] = useState(initial.alpha);
  const [doLabel, setDoLabel] = useState(initial.doLabel);
  const [labelSize, setLabelSize] = useState(initial.labelSize);
  const [repel, setRepel] = useState(initial.repel);
  const [legendPos, setLegendPos] = useState(initial.legendPos);
  const [fontSize, setFontSize] = useState(initial.fontSize);
  const [palette, setPalette] = useState(initial.palette);
  const [dotScale, setDotScale] = useState(initial.dotScale);
  const [logScale, setLogScale] = useState(initial.logScale);

  // ── Advanced ────────────────────────────────────────────────────
  const [dpi, setDpi] = useState(initial.dpi);
  const [format, setFormat] = useState(initial.format);
  const [width, setWidth] = useState(initial.width);
  const [height, setHeight] = useState(initial.height);
  const [splitBy, setSplitBy] = useState(initial.splitBy);
  const [ncol, setNcol] = useState(initial.ncol);
  // A saved figure keeps its own size; a new one is fitted to its content.
  const [sizePreset, setSizePreset] = useState(initialParams?.width ? 'custom' : 'auto');
  const sizeContent = React.useMemo(() => ({
    features: baseParams.features || [],
    groups: Number(baseParams.groupCount) || 0,
    ncol,
    legend: legendPos,
  }), [baseParams.features, baseParams.groupCount, ncol, legendPos]);
  useEffect(() => {
    const size = presetSize(sizePreset, plotType, sizeContent);
    if (!size) return;
    setWidth(size.width);
    setHeight(size.height);
  }, [plotType, sizeContent, sizePreset]);
  const choosePreset = (id) => {
    setSizePreset(id);
    const preset = SIZE_PRESETS.find((item) => item.id === id);
    if (preset?.fontSize) setFontSize(preset.fontSize);
    if (['single', 'onehalf', 'double'].includes(id) && plotType === 'UMAP' && ptSize >= 1) setPtSize(0.4);
  };
  const setCustomSize = (setter) => (value) => {
    setSizePreset('custom');
    setter(Number.isFinite(value) ? Math.min(MAX_SIZE_IN, Math.max(MIN_SIZE_IN, value)) : value);
  };

  // ── Gallery organisation ────────────────────────────────────────
  const [galleryName, setGalleryName] = useState(initialGallery?.name || '');
  const [collection, setCollection] = useState(initialGallery?.collection || '');
  const [tagText, setTagText] = useState((initialGallery?.tags || []).join(', '));
  const collectionListId = useId();

  // ── Preview state ───────────────────────────────────────────────
  const [previewB64, setPreviewB64] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(null);

  // ── Save state ──────────────────────────────────────────────────
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(null);
  const [saveError, setSaveError] = useState(null);

  const debounceRef = useRef(null);
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const previousFocusRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Build params object for R
  const buildParams = useCallback(() => ({
    plot_type:       plotType,
    group_by:        baseParams.groupBy || 'seurat_clusters',
    features:        baseParams.features || [],
    title,
    subtitle,
    x_label:         xLabel || null,
    y_label:         yLabel || null,
    pt_size:         ptSize,
    alpha,
    label:           doLabel,
    label_size:      labelSize,
    repel,
    legend_position: legendPos,
    font_size:       fontSize,
    color_palette:   palette,
    dot_scale:       dotScale,
    log_scale:       logScale,
    split_by:        splitBy || null,
    ncol:            ncol ? parseInt(ncol) : null,
  }), [plotType, baseParams, title, subtitle, xLabel, yLabel,
       ptSize, alpha, doLabel, labelSize, repel, legendPos,
       fontSize, palette, dotScale, logScale, splitBy, ncol]);

  // ── Auto-refresh preview (debounced 800ms) ───────────────────────
  const refreshPreview = useCallback(async (params) => {
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const data = await window.electronAPI.apiRequest('/export-preview', {
        method: 'POST',
        // X-Object-ID scopes the request to this user's live R object. Unlike the
        // pipeline pages (which go through App.callApi), this panel calls apiRequest
        // directly, so it must attach the header itself — without it the server
        // resolves the owner-only R state key, R finds no object, and returns
        // {error:"No object loaded"} which the proxy masks as a generic 502.
        headers: { 'Content-Type': 'application/json', 'X-Object-ID': objectId },
        body: JSON.stringify(params)
      });
      if (data.error) throw responseError(data);
      if (data.result?.base64) setPreviewB64(data.result.base64);
    } catch (e) {
      setPreviewError(publicErrorMessage(e, 'Preview could not be rendered. Review the figure settings and try again.'));
    } finally {
      setPreviewLoading(false);
    }
  }, [objectId]);

  // Trigger debounced refresh on any param change
  useEffect(() => {
    if (!isOpen) return;
    if (previewUnavailableReason) {
      // Known-doomed request: don't call R. Clear any stale preview/error so the
      // pane shows the informational notice rather than a spinner or "Preview failed".
      if (debounceRef.current) clearTimeout(debounceRef.current);
      setPreviewB64(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return undefined;
    }
    const params = {
      ...buildParams(),
      width: Number(width) || 6,
      height: Number(height) || 4.5,
      res: previewResolution(Number(width) || 6, Number(height) || 4.5),
    };
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => refreshPreview(params), 800);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [buildParams, height, isOpen, refreshPreview, previewUnavailableReason, width]);

  // Reset on open
  useEffect(() => {
    if (isOpen) {
      setPreviewB64(null);
      setSaveSuccess(null);
      setSaveError(null);
    }
  }, [isOpen]);

  // Keep keyboard and screen-reader interaction inside the editor while it is
  // open, and return focus to the control that launched it when it closes.
  useEffect(() => {
    if (!isOpen) return undefined;

    previousFocusRef.current = document.activeElement;
    const dialog = dialogRef.current;
    const previousInertValues = new Map();

    // Inert each body subtree outside the overlay. The editor can live at
    // different depths in the app tree, so walk the path to it instead of
    // assuming a particular application-root element.
    const overlay = dialog?.parentElement;
    const makeOutsideContentInert = (parent) => {
      [...parent.children].forEach((child) => {
        if (child === overlay) return;
        if (child.contains(overlay)) {
          makeOutsideContentInert(child);
          return;
        }
        previousInertValues.set(child, child.inert === true);
        child.inert = true;
      });
    };
    if (overlay) makeOutsideContentInert(document.body);

    closeButtonRef.current?.focus({ preventScroll: true });

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = [...(dialog?.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ) || [])].filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
      if (!focusable.length) {
        event.preventDefault();
        dialog?.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog?.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog?.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previousInertValues.forEach((wasInert, element) => { element.inert = wasInert; });
      const previousFocus = previousFocusRef.current;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [isOpen]);

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    setSaveSuccess(null);

    const params = buildParams();
    const exportParams = { ...params, format, width, height, dpi, ...(revisionOf ? { revision_of: revisionOf } : {}) };

    try {
      let result = {};
      if (serverFigureExportEnabled) {
        const data = await window.electronAPI.apiRequest('/export-figure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Object-ID': objectId },
          body: JSON.stringify(exportParams),
        });
        if (data.error) throw responseError(data);
        result = data.result || {};
      }
      const fileName = safeFigureFileName(result.file_name) || safeFigureFileName(result.file_path);

      if (canSaveToProject) {
        const saved = await window.electronAPI.createProjectFigure(figureProject.projectId, {
          analysisObjectId: objectId,
          plotType,
          title: galleryName.trim() || title || plotType,
          params: exportParams,
          fileFormat: format,
          thumbnailB64: previewB64 || result.thumbnail_b64 || '',
          collection,
          tags: parseTags(tagText),
        });
        setSaveSuccess(`Saved to the ${figureProject.projectName || 'project'} gallery${fileName ? ` and exported as ${fileName}` : ''}.`);
        figureProject.notifySaved?.(saved);
        if (onSaved) onSaved(saved);
        return;
      }

      // Persist to figure gallery via Electron IPC
      const record = {
        id:           `fig-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        userEmail:    userEmail,
        objectId:     objectId,
        plotType:     plotType,
        title:        title || plotType,
        params:       exportParams,
        filePath:     fileName,
        fileFormat:   format,
        thumbnailB64: result.thumbnail_b64 || previewB64 || '',
      };

      if (window.electronAPI?.saveFigure) {
        await window.electronAPI.saveFigure(record);
      }
      figureProject.notifySaved?.(record);

      setSaveSuccess(fileName ? `Saved as ${fileName}` : 'Saved to Figure Gallery.');
      if (onSaved) onSaved(record);
    } catch (e) {
      setSaveError(publicErrorMessage(e, 'Figure could not be saved. Review the figure settings and try again.'));
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  const isUMAP       = plotType === 'UMAP';

  return (
    <div className="fixed inset-0 z-50 flex">
      {/* Backdrop */}
      <div className="flex-1 bg-black/50 backdrop-blur-sm" onClick={onClose} />

      {/* Panel */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="figure-save-panel-title"
        className="w-[900px] max-w-[95vw] bg-background border-l border-border flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border shrink-0 bg-surface">
          <div className="flex items-center gap-3">
            <Image size={20} className="text-primary" />
            <div>
              <h3 id="figure-save-panel-title" className="font-bold text-text text-sm">{revisionOf ? 'Edit figure' : 'Save to Figure Gallery'}</h3>
              <p className="text-xs text-textMuted">{plotTypeLabel(plotType)} · Figure settings</p>
            </div>
          </div>
          <button ref={closeButtonRef} onClick={onClose} aria-label="Close figure editor" className="text-textMuted hover:text-text transition-colors p-1 rounded hover:bg-white/10">
            <X size={18} />
          </button>
        </div>

        {/* Body: params (left) + preview (right) */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0">
          {/* Left: parameter controls */}
          <div className="w-full md:w-72 flex-shrink-0 overflow-y-auto custom-scrollbar p-4 border-b md:border-b-0 md:border-r border-border max-h-[45vh] md:max-h-none">

            {canSaveToProject && (
              <CollapsibleSection title="Gallery" icon={Image}>
                <FieldRow label="Gallery name" value={galleryName} onChange={setGalleryName} placeholder={title || plotTypeLabel(plotType)} />
                <div>
                  <label htmlFor={`${collectionListId}-input`} className="block text-xs text-textMuted font-medium mb-1">Collection</label>
                  <input
                    id={`${collectionListId}-input`} list={collectionListId} value={collection}
                    onChange={(event) => setCollection(event.target.value)} placeholder="e.g. Figure 2"
                    className="w-full bg-background border border-border rounded px-3 py-1.5 text-sm text-text focus:outline-none focus:border-primary"
                  />
                  <datalist id={collectionListId}>
                    {(figureProject.collections || []).map((name) => <option key={name} value={name} />)}
                  </datalist>
                </div>
                <FieldRow label="Tags (comma-separated)" value={tagText} onChange={setTagText} placeholder="main, supplement" />
              </CollapsibleSection>
            )}

            <CollapsibleSection title="Labels" icon={Type}>
              <FieldRow label="Title" value={title} onChange={setTitle} placeholder={plotTypeLabel(plotType)} />
              <FieldRow label="Subtitle" value={subtitle} onChange={setSubtitle} placeholder="Optional subtitle" />
              <FieldRow label="X-Axis Label" value={xLabel} onChange={setXLabel} placeholder="Auto" />
              <FieldRow label="Y-Axis Label" value={yLabel} onChange={setYLabel} placeholder="Auto" />
              {isUMAP && (
                <div className="space-y-3 pt-1 border-t border-border/30">
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-textMuted font-medium">Cluster Labels</label>
                    <button
                      role="switch"
                      aria-checked={doLabel}
                      aria-label="Cluster Labels"
                      onClick={() => setDoLabel(v => !v)}
                      className={`relative w-10 h-5 rounded-full transition-colors ${doLabel ? 'bg-primary' : 'bg-slate-600'}`}
                    >
                      <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${doLabel ? 'translate-x-5' : ''}`} />
                    </button>
                  </div>
                  {doLabel && (
                    <>
                      <SliderRow label="Label Size" value={labelSize} min={2} max={10} step={0.5} onChange={setLabelSize} />
                      <div className="flex items-center justify-between">
                        <label className="text-xs text-textMuted font-medium">Repel Labels</label>
                        <button
                          role="switch"
                          aria-checked={repel}
                          aria-label="Repel Labels"
                          onClick={() => setRepel(v => !v)}
                          className={`relative w-10 h-5 rounded-full transition-colors ${repel ? 'bg-primary' : 'bg-slate-600'}`}
                        >
                          <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${repel ? 'translate-x-5' : ''}`} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="Appearance" icon={Palette}>
              {/* Color palette picker */}
              <div>
                <label className="block text-xs text-textMuted font-medium mb-2">Color Palette</label>
                <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar pr-1">
                  {PALETTES.map(p => (
                    <button
                      key={p.name}
                      onClick={() => setPalette(p.name)}
                      className={`w-full flex items-center gap-2 px-2 py-1.5 rounded text-left transition-all border ${
                        palette === p.name
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-transparent hover:border-border text-textMuted hover:text-text'
                      }`}
                    >
                      <div className="flex gap-0.5 shrink-0">
                        {p.colors.map((c, i) => (
                          <div key={i} className="w-3 h-3 rounded-sm" style={{ backgroundColor: c }} />
                        ))}
                      </div>
                      <span className="text-xs font-medium truncate">{p.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {isUMAP && (
                <SliderRow label="Point Size" value={ptSize} min={0.1} max={5} step={0.1} onChange={setPtSize} />
              )}
              <SliderRow label="Point opacity" value={alpha} min={0.1} max={1} step={0.05} onChange={setAlpha} hint="Transparency (1 = opaque)" />
              <SliderRow label="Base Font Size" value={fontSize} min={8} max={24} step={1} onChange={setFontSize} />

              {/* Legend position */}
              <div>
                <label className="block text-xs text-textMuted font-medium mb-2">Legend Position</label>
                <div className="flex flex-wrap gap-1.5">
                  {LEGEND_POS.map(p => (
                    <button
                      key={p}
                      onClick={() => setLegendPos(p)}
                      className={`px-2 py-1 rounded text-xs font-medium capitalize border transition-all ${
                        legendPos === p
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-textMuted hover:text-text'
                      }`}
                    >{p}</button>
                  ))}
                </div>
              </div>

              {plotType === 'DotPlot' && (
                <SliderRow label="Dot Scale" value={dotScale} min={1} max={20} step={1} onChange={setDotScale} hint="Max dot diameter" />
              )}
              {plotType === 'FeaturePlot' && (
                <div className="flex items-center justify-between">
                  <div>
                    <label className="text-xs text-textMuted font-medium">Log Scale Colors</label>
                    <p className="text-xs text-slate-500">log_scale in FeaturePlot</p>
                  </div>
                  <button
                    role="switch"
                    aria-checked={logScale}
                    aria-label="Log Scale Colors"
                    onClick={() => setLogScale(v => !v)}
                    className={`relative w-10 h-5 rounded-full transition-colors ${logScale ? 'bg-primary' : 'bg-slate-600'}`}
                  >
                    <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${logScale ? 'translate-x-5' : ''}`} />
                  </button>
                </div>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="Size and format" icon={Settings2}>
              <div>
                <label htmlFor={`${collectionListId}-size`} className="block text-xs text-textMuted font-medium mb-1">Size</label>
                <select
                  id={`${collectionListId}-size`}
                  value={sizePreset}
                  onChange={e => choosePreset(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-1.5 text-sm text-text focus:outline-none focus:border-primary"
                >
                  {SIZE_PRESETS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
                <p className="text-xs text-slate-500 mt-1">{SIZE_PRESETS.find(item => item.id === sizePreset)?.hint}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <FieldRow label="Width (in)" value={width} onChange={setCustomSize(setWidth)} type="number" />
                  <p className="text-xs text-slate-500 mt-0.5">{Number.isFinite(Number(width)) ? `${inToMm(Number(width))} mm` : ''}</p>
                </div>
                <div>
                  <FieldRow label="Height (in)" value={height} onChange={setCustomSize(setHeight)} type="number" />
                  <p className="text-xs text-slate-500 mt-0.5">{Number.isFinite(Number(height)) ? `${inToMm(Number(height))} mm` : ''}</p>
                </div>
              </div>
              <div>
                <label className="block text-xs text-textMuted font-medium mb-2">Format</label>
                <div className="flex gap-1.5">
                  {['png','pdf','svg'].map(f => (
                    <button
                      key={f}
                      onClick={() => setFormat(f)}
                      className={`flex-1 py-1.5 rounded text-xs font-medium border transition-all ${
                        format === f ? 'border-primary bg-primary/10 text-primary' : 'border-border text-textMuted'
                      }`}
                    >{f}</button>
                  ))}
                </div>
              </div>
              {/* DPI - only for png */}
              {format === 'png' && (
                <div>
                  <label className="block text-xs text-textMuted font-medium mb-2">Resolution (DPI)</label>
                  <div className="flex gap-1.5">
                    {[150, 300, 600].map(d => (
                      <button
                        key={d}
                        onClick={() => setDpi(d)}
                        className={`flex-1 py-1.5 rounded text-xs font-bold border transition-all ${
                          dpi === d ? 'border-primary bg-primary/10 text-primary' : 'border-border text-textMuted'
                        }`}
                      >{d}</button>
                    ))}
                  </div>
                </div>
              )}
              <details className="text-xs text-textMuted">
                <summary className="cursor-pointer flex items-center gap-1"><Info size={12} /> Figures for a manuscript</summary>
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  <li>Pick the column width your journal uses; the preview is drawn at that size, so what you see is what prints.</li>
                  <li>Most journals ask for 5–8 pt text at print size. The journal presets set 7 pt.</li>
                  <li>PDF or SVG keeps text and lines editable. For images use PNG at 300 dpi, or 600 dpi for line art.</li>
                  <li>Column widths differ by journal; check its author guidelines and use Custom size if needed.</li>
                </ul>
              </details>
            </CollapsibleSection>

            <CollapsibleSection title="Split / Multi-panel" icon={Layers} defaultOpen={false}>
              <FieldRow
                label="Split By (metadata column)"
                value={splitBy}
                onChange={setSplitBy}
                placeholder="e.g. sample_id"
              />
              <FieldRow
                label="Columns (ncol)"
                value={ncol}
                onChange={setNcol}
                type="number"
                placeholder="Auto"
              />
            </CollapsibleSection>
          </div>

          {/* Right: preview */}
          <div className="flex-1 flex flex-col min-w-0 p-5">
            {/* Preview card — white background mimics publication */}
            <div className="flex-1 relative flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-medium text-textMuted">Preview (white background)</span>
                <button
                  onClick={() => refreshPreview(buildParams())}
                  disabled={previewLoading || Boolean(previewUnavailableReason)}
                  className="flex items-center gap-1.5 text-xs text-primary hover:text-on-accent border border-primary/40 hover:border-primary px-2.5 py-1.5 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RefreshCw size={12} className={previewLoading ? 'animate-spin' : ''} />
                  Refresh
                </button>
              </div>

              <div className="flex-1 bg-white rounded-xl border border-slate-200 shadow-inner flex items-center justify-center relative overflow-hidden min-h-0">
                {previewLoading && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 z-10">
                    <Loader2 size={28} className="text-primary animate-spin mb-2" />
                    <p className="text-slate-500 text-xs font-medium">Rendering preview…</p>
                  </div>
                )}
                {previewUnavailableReason && !previewLoading && (
                  <div className="text-center p-6 text-slate-500">
                    <Info size={30} className="mx-auto mb-2 text-primary/70" />
                    <p className="text-xs font-medium text-slate-600 mb-1">Preview unavailable</p>
                    <p className="text-xs text-slate-400">{previewUnavailableReason}</p>
                  </div>
                )}
                {previewError && !previewLoading && !previewUnavailableReason && (
                  <div className="text-center p-6 text-slate-500">
                    <AlertCircle size={32} className="mx-auto mb-2 text-amber-500" />
                    <p className="text-xs font-medium text-slate-600 mb-1">Preview failed</p>
                    <p className="text-xs text-slate-400">{previewError}</p>
                  </div>
                )}
                {previewB64 && !previewError && !previewUnavailableReason && (
                  <img
                    src={previewB64}
                    alt="Plot preview"
                    className="max-w-full max-h-full object-contain"
                  />
                )}
                {!previewB64 && !previewLoading && !previewError && !previewUnavailableReason && (
                  <div className="text-center text-slate-400 p-6">
                    <Image size={40} className="mx-auto mb-3 opacity-30" />
                    <p className="text-xs">Preparing figure preview…</p>
                  </div>
                )}
              </div>
            </div>

            {/* Save button + status */}
            <div className="mt-4 space-y-2 shrink-0">
              {saveSuccess && (
                <div className="flex items-center gap-2 text-success text-xs p-2.5 bg-success/10 border border-success/30 rounded-lg">
                  <CheckCircle2 size={14} />
                  <span>{saveSuccess}</span>
                </div>
              )}
              {saveError && (
                <div className="flex items-center gap-2 text-danger text-xs p-2.5 bg-danger/10 border border-danger/30 rounded-lg">
                  <AlertCircle size={14} />
                  <span>{saveError}</span>
                </div>
              )}
              <button
                onClick={handleSave}
                disabled={!canSave || saving || previewLoading || !previewB64 || Boolean(previewError)}
                className="w-full btn btn-primary h-12 flex items-center justify-center gap-2 text-sm font-bold"
              >
                {saving
                  ? <><Loader2 size={16} className="animate-spin" /> Saving…</>
                  : <><Download size={16} /> {revisionOf ? 'Save as new version' : 'Save to Figure Gallery'}</>
                }
              </button>
              <p className="text-xs text-slate-500 text-center">
                {canSaveToProject
                  ? `Saves this figure, its settings and a preview to the ${figureProject.projectName || 'project'} gallery, linked to the analysis it was drawn from.`
                  : serverFigureExportEnabled
                    ? 'Saves figure metadata and a preview to the private gallery.'
                    : 'Open an analysis in a project you can edit to save figures; file export is not available in this deployment.'}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
