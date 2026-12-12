import React, { useEffect, useRef, useState } from 'react';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

export default function REnvironment({ reference, projectId }) {
  const [manifest, setManifest] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  useEffect(() => { request.current += 1; setManifest(null); setError(''); setBusy(false); return () => { request.current += 1; }; }, [reference?.id, projectId]);
  const inspect = async () => {
    const current = ++request.current;
    setBusy(true); setError('');
    try {
      const value = await window.electronAPI.getExpertREnvironment(projectId);
      if (value?.r?.version !== reference.rVersion || value?.runtime?.imageId !== reference.imageId) throw new Error('Environment changed');
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical(value)) + '\n'));
      if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') !== reference.manifestSha256) throw new Error('Environment changed');
      if (request.current === current) setManifest(value);
    } catch { if (request.current === current) setError('The package versions could not be loaded. Try again in a moment.'); }
    finally { if (request.current === current) setBusy(false); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(manifest, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `r-environment-${reference.manifestSha256}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  if (!reference) return <p className="text-sm text-textMuted">The R version has not been recorded yet.</p>;
  return <section className="card p-4 space-y-3" aria-labelledby="r-environment-title">
    <h3 id="r-environment-title" className="font-medium">R version</h3>
    <p className="text-sm text-textMuted">R {reference.rVersion} · Bioconductor {reference.bioconductor}</p>
    <button type="button" className="btn btn-secondary text-xs" disabled={busy || !window.electronAPI?.getExpertREnvironment} onClick={inspect}>{busy ? 'Loading…' : 'Show package versions'}</button>
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    {manifest && <>
      <p className="text-sm text-textMuted">{manifest.packages.length} R packages</p>
      <button type="button" className="btn btn-secondary text-xs" onClick={download}>Download the full list</button>
      <details><summary className="text-sm cursor-pointer">Packages</summary><div className="max-h-72 overflow-auto mt-2"><table className="w-full text-xs text-left"><thead><tr><th className="p-2">Package</th><th className="p-2">Version</th><th className="p-2">Source</th></tr></thead><tbody>{manifest.packages.map(pkg => <tr key={pkg.name}><td className="p-2">{pkg.name}</td><td className="p-2">{pkg.version}</td><td className="p-2 break-all">{pkg.source.url || pkg.source.gitUrl || pkg.source.repository || (pkg.source.kind === 'r-distribution' ? 'R distribution' : 'Source not recorded')}{pkg.source.remoteSha ? ` @ ${pkg.source.remoteSha}` : ''}</td></tr>)}</tbody></table></div></details>
    </>}
  </section>;
}
