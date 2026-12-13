import React, { useState } from 'react';
import { Download } from 'lucide-react';

export function GroupInspector({ group, total, pointsOnly, onClear, navigate }) {
  const { summary, count } = group;
  return <section aria-label="Selected group" className="text-xs text-text mb-2 rounded bg-primary/5 p-2 overflow-y-auto max-h-64">
    <div className="flex items-start justify-between gap-2">
      <strong className="break-all">{group.name}</strong>
      <button type="button" onClick={onClear} className="text-primary underline">Clear</button>
    </div>
    <p className="my-1">{count.toLocaleString()} {pointsOnly ? 'points' : 'cells'}{total > 0 && ' · ' + (count * 100 / total).toFixed(1) + '%'}</p>
    {summary && <>
      <p className="font-medium mt-2">Medians</p>
      {Object.entries({ 'RNA counts': summary.counts, 'Genes detected': summary.genes, 'Mitochondrial %': summary.mitochondrial })
        .map(([key, value]) => <div className="flex justify-between gap-1" key={key}><span>{key}</span><span>{value?.toLocaleString() ?? '—'}</span></div>)}
      {['samples', 'conditions'].map(key => Array.isArray(summary[key]) && summary[key].length > 0 && (
        <details key={key} className="mt-2">
          <summary className="cursor-pointer">Top {key}</summary>
          {summary[key].map((row, index) => <div key={index} className="flex justify-between gap-1">
            <span className="break-all">{row.label || 'Unlabelled'}</span><span>{row.count.toLocaleString()}</span>
          </div>)}
        </details>
      ))}
    </>}
    {navigate && <div className="mt-2 flex flex-wrap gap-2 text-primary underline">
      <button onClick={() => navigate('geneviewer')}>Gene expression</button>
      <button onClick={() => navigate('deg')}>Marker genes</button>
    </div>}
  </section>;
}

export function CameraDownload({ graphRef, groups, highlight, pointsOnly }) {
  const [legend, setLegend] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const download = async () => {
    setBusy(true);
    setError(false);
    try {
      const graph = graphRef.current;
      const { renderPlotPng } = await import('../components/PlotlyRenderer');
      const image = new Image();
      image.src = await renderPlotPng(graph, 2);
      await image.decode();
      if (!graph.isConnected || graph !== graphRef.current) return;
      const canvas = document.createElement('canvas');
      const rows = Math.max(1, Math.floor((image.height - 100) / 36));
      canvas.width = image.width + (legend ? 390 * Math.ceil(groups.length / rows) : 0);
      canvas.height = image.height;
      if (canvas.width > 16000 || canvas.width * canvas.height > 32000000) throw new Error();
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0);
      if (legend) {
        ctx.font = 'bold 22px sans-serif';
        ctx.fillStyle = '#142337';
        ctx.fillText(pointsOnly ? 'Displayed points' : 'Cells per group', image.width + 14, 42);
        ctx.font = '20px sans-serif';
        groups.forEach((group, i) => {
          const x = image.width + 14 + Math.floor(i / rows) * 390;
          const y = 85 + (i % rows) * 36;
          ctx.fillStyle = highlight == null || highlight === i ? group.color : '#cbd5e1';
          ctx.fillRect(x, y - 15, 16, 16);
          ctx.fillStyle = '#142337';
          ctx.fillText(group.name, x + 26, y, 230);
          ctx.textAlign = 'right';
          ctx.fillText(group.count.toLocaleString(), x + 356, y);
          ctx.textAlign = 'left';
        });
      }
      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      link.download = 'UMAP-3D.png';
      link.click();
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  return <>
    <label className="text-xs flex items-center gap-1"><input type="checkbox" checked={legend} onChange={e => setLegend(e.target.checked)} />Include key</label>
    <button type="button" className="btn btn-secondary" disabled={busy} onClick={download}><Download size={15} />{busy ? 'Preparing…' : 'Download current view'}</button>
    {error && <span role="alert" className="text-xs text-danger">Could not export this view. Try again without the key.</span>}
  </>;
}
