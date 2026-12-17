import React, { useState } from 'react';
import { categories, methodCategory } from '../../shared/methodCategories.mjs';
import { singleMethodPackage } from '../../shared/singleMethodPackage.mjs';

const sources = import.meta.glob('../../trusted-methods/methods/*.R', { query: '?raw', import: 'default' });

export default function MethodBrowser({ onSelect, onError }) {
  const [catalog, setCatalog] = useState(null);
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  async function load(method) {
    setLoading(true);
    try {
      if (!method) {
        setCatalog((await import('../../trusted-methods/catalog.json')).default);
        return;
      }
      const source = await sources[`../../trusted-methods/${method.entry}`]();
      onSelect(singleMethodPackage({ ...method, source }, catalog.runtimeProfileId));
      setCatalog(null);
    } catch (error) { onError(error.message); }
    finally { setLoading(false); }
  }

  const matches = catalog?.methods.filter(m => (!category || methodCategory(m.key) === category)
    && [m.title, m.key, m.summary].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="mt-3 text-sm">
    <button className="btn btn-secondary" disabled={loading} aria-expanded={!!catalog}
      onClick={() => catalog ? setCatalog(null) : load()}>{catalog ? 'Hide methods' : 'Browse methods'}</button>
    {catalog && <>
      <div className="my-3 flex flex-wrap gap-2">
        <select aria-label="Analysis category" className="rounded border border-border bg-surface p-2"
          value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {categories.map(c => <option key={c}>{c}</option>)}
        </select>
        <input className="min-w-0 flex-1 rounded border border-border bg-surface p-2" type="search"
          aria-label="Search methods" placeholder="Search methods" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <p role="status">{matches.length} of {catalog.methods.length} workflows</p>
      <ul className="max-h-72 overflow-y-auto">
        {matches.map(m => <li key={m.key} className="flex items-center justify-between gap-3 border-b border-border py-3">
          <div><strong>{m.title}</strong><p className="text-textMuted">{m.summary}</p></div>
          <button className="btn btn-secondary" aria-label={`Review ${m.title}`} disabled={loading} onClick={() => load(m)}>Review</button>
        </li>)}
      </ul>
    </>}
  </div>;
}
