import React, { useCallback, useEffect, useRef, useState } from 'react';
import { APP_NAME } from '../brand';
import { CheckCircle2, Cpu, Laptop, Loader2, Server, Trash2 } from 'lucide-react';
import { apiUrl } from '../api';
import { formatDay } from '../dates';
import { visibleInterval } from '../hooks/visibleInterval';

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(apiUrl(path), {
      credentials: 'include',
      ...options,
      headers: {
        'X-Cairn-Csrf': '1',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
  } catch {
    return { ok: false, error: 'Could not reach the server.' };
  }
  if (response.status === 204) return { ok: true, data: null };
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) return { ok: false, status: response.status, error: data?.error || 'Something went wrong.' };
  return { ok: true, data };
}

function lastSeenText(runner) {
  if (runner.online) return 'Online';
  if (!runner.lastSeenAt) return 'Never connected';
  const minutes = Math.round((Date.now() - new Date(runner.lastSeenAt).getTime()) / 60000);
  if (minutes < 60) return `Offline · seen ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Offline · seen ${hours} h ago`;
  return `Offline · seen ${formatDay(runner.lastSeenAt)}`;
}

function initialCode() {
  try {
    const code = new URLSearchParams(window.location.search).get('pair');
    return code && /^[A-Za-z0-9-]{8,9}$/.test(code) ? code.toUpperCase() : '';
  } catch {
    return '';
  }
}

export default function ComputeRunners({ isActive }) {
  const [state, setState] = useState({ phase: 'loading', runners: [], computeMode: 'hybrid', error: '' });
  const [initialPairCode] = useState(initialCode);
  const [code, setCode] = useState(initialPairCode);
  const [name, setName] = useState('');
  const [pairing, setPairing] = useState({ phase: 'idle', message: '' });

  const load = useCallback(async () => {
    const result = await request('/api/runners');
    if (!result.ok) {
      setState((current) => ({ ...current, phase: 'error', error: result.error }));
      return;
    }
    setState({ phase: 'ready', runners: result.data.runners, computeMode: result.data.computeMode, error: '' });
  }, []);
  // Tell the header's compute indicator to refresh after a change here.
  const notifyChanged = () => { try { window.dispatchEvent(new Event('cairn:runners-changed')); } catch { /* header refreshes on its own timer */ } };

  useEffect(() => {
    if (!isActive) return undefined;
    load();
    return visibleInterval(load, 10000);
  }, [isActive, load]);

  const approve = async (event, codeToApprove = code) => {
    event?.preventDefault();
    setPairing({ phase: 'saving', message: 'Connecting…' });
    const result = await request('/api/runners/pair', { method: 'POST', body: JSON.stringify({ code: codeToApprove, name: name.trim() || undefined }) });
    if (!result.ok) {
      setPairing({ phase: 'error', message: result.error });
      return;
    }
    setCode('');
    setName('');
    // A computer someone just connected is where they mean to run analyses.
    const runner = result.data.runner;
    if (runner?.id && !runner.isDefault) {
      await request('/api/runners/default', { method: 'PUT', body: JSON.stringify({ runnerId: runner.id }) });
    }
    setPairing({ phase: 'success', message: runner.reconnected
      ? `Connected "${runner.name}" again. Once it is online, the versions and files saved on it can be opened and new analyses run on it.`
      : `Connected "${runner.name}". New analyses run on it once it is online.` });
    try {
      if (window.location.search.includes('pair=')) window.history.replaceState(null, '', window.location.pathname);
    } catch { /* address bar is cosmetic */ }
    load();
    notifyChanged();
  };

  const makeDefault = async (runnerId) => {
    const result = await request('/api/runners/default', { method: 'PUT', body: JSON.stringify({ runnerId }) });
    if (!result.ok) setState((current) => ({ ...current, error: result.error }));
    load();
    notifyChanged();
  };

  const remove = async (runner) => {
    if (!window.confirm(`Disconnect "${runner.name}"? Any analysis running or waiting on it will stop. Saved versions and files kept only on it cannot be opened until you connect it again. They stay on that computer.`)) return;
    const result = await request(`/api/runners/${encodeURIComponent(runner.id)}`, { method: 'DELETE' });
    if (!result.ok) setState((current) => ({ ...current, error: result.error }));
    // The note that it was connected no longer holds.
    else setPairing((current) => (current.phase === 'success' ? { phase: 'idle', message: '' } : current));
    load();
    notifyChanged();
  };

  // In the desktop app, the code its own runner is waiting on is approved
  // without a click: the app says so, not the address, so a pairing link
  // opened from anywhere else still asks first.
  const [ownComputer, setOwnComputer] = useState(false);
  const askedDesktop = useRef(false);
  useEffect(() => {
    const ask = window.desktopShell?.pendingPairCode;
    if (!initialPairCode || state.phase !== 'ready' || askedDesktop.current || typeof ask !== 'function') return;
    askedDesktop.current = true;
    const bare = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    Promise.resolve(ask()).then((own) => {
      if (!own || bare(own) !== bare(initialPairCode)) return;
      setOwnComputer(true);
      approve(undefined, initialPairCode);
    }).catch(() => {});
  });

  // The desktop app and the runner open this page with ?pair=CODE.
  const pendingCode = Boolean(initialPairCode) && pairing.phase !== 'success';
  const connectingOwn = ownComputer && pendingCode && pairing.phase !== 'error';
  const inDesktopApp = typeof window !== 'undefined' && Boolean(window.desktopShell);
  const codeLength = code.replace(/[^A-Z0-9]/g, '').length;
  const codeForm = (
    <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={approve}>
      <div className="space-y-1.5">
        <label htmlFor="runner-code" className="block text-sm font-semibold text-text">Code</label>
        <input
          id="runner-code"
          value={code}
          onChange={(event) => {
            setCode(event.target.value.toUpperCase());
            // An edited code has not been tried yet; drop the last attempt's error.
            setPairing((current) => (current.phase === 'error' ? { phase: 'idle', message: '' } : current));
          }}
          aria-describedby={codeLength !== 8 ? 'runner-code-hint' : undefined}
          placeholder="ABCD-1234"
          autoComplete="off"
          spellCheck={false}
          maxLength={9}
          className="w-36 rounded-lg border border-border bg-background px-3 py-2.5 font-mono text-sm tracking-wider text-text outline-none focus:border-primary"
        />
      </div>
      <div className="min-w-48 flex-1 space-y-1.5">
        <label htmlFor="runner-name" className="block text-sm font-semibold text-text">Name <span className="font-normal text-textMuted">(optional)</span></label>
        <input
          id="runner-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Lab workstation"
          maxLength={80}
          className="w-full rounded-lg border border-border bg-background px-3 py-2.5 text-sm text-text outline-none focus:border-primary"
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={codeLength !== 8 || pairing.phase === 'saving'}>
        {pairing.phase === 'saving' ? 'Connecting…' : 'Connect'}
      </button>
      {/* Always present, so the card does not grow on the first keystroke. */}
      <p id="runner-code-hint" className="min-h-4 basis-full text-xs text-textMuted">
        {codeLength === 8 ? '' : codeLength === 0 ? 'Enter the code (8 letters and digits; the hyphen is optional) to connect.'
          : codeLength > 8 ? 'The code has 8 letters and digits; this has too many.'
          : `${8 - codeLength} more character${8 - codeLength === 1 ? '' : 's'} to go.`}
      </p>
    </form>
  );

  const serverRuns = state.computeMode !== 'runner';
  const hasDefault = state.runners.some((runner) => runner.isDefault);

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="page-column space-y-6">
        <header>
          <h2 className="page-title">Compute</h2>
          <p className="mt-2 text-sm leading-6 text-textMuted">
            Analyses run on this app's server unless you connect one of your own computers below. Data and R work stay on whichever computer runs them. In projects you share, versions saved on your computer are also copied to this app's server, so other members can open them.
          </p>
        </header>

        <section className="rounded-xl border border-border bg-surface p-5 shadow-sm lg:p-6">
          <div className="mb-4 flex items-start gap-3">
            <div className="rounded-lg bg-primary/10 p-2 text-primary"><Cpu size={20} /></div>
            <div>
              <h3 className="font-semibold text-text">Where analyses run</h3>
              <p className="mt-1 text-sm leading-5 text-textMuted">
                {hasDefault
                  ? 'New analyses run on the computer marked Default.'
                  : serverRuns
                    ? 'New analyses run on this app’s server. Connect a computer to run them there instead.'
                    : 'Connect a computer to start running analyses.'}
              </p>
            </div>
          </div>

          {state.phase === 'loading' && (
            <p className="flex items-center gap-2 text-sm text-textMuted"><Loader2 size={16} className="animate-spin" />Loading…</p>
          )}
          {state.error && <p role="alert" className="text-sm text-danger">{state.error}</p>}

          {state.phase === 'ready' && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {serverRuns && (
                <li className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Server size={18} className="text-textMuted" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-text">This app’s server</p>
                    <p className="text-xs text-textMuted">Shared with other people using this app. For large datasets, connect your own computer.</p>
                  </div>
                  {!hasDefault
                    ? (state.runners.length > 0 && <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">Default</span>)
                    : <button type="button" className="btn btn-secondary px-3 py-1.5 text-xs" onClick={() => makeDefault(null)}>Use for new analyses</button>}
                </li>
              )}
              {state.runners.map((runner) => (
                <li key={runner.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Laptop size={18} className="text-textMuted" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-text">{runner.name}</p>
                    <p className="text-xs text-textMuted">
                      <span className={`mr-1 inline-block h-2 w-2 rounded-full align-middle ${runner.online ? 'bg-success' : 'bg-textMuted/40'}`} aria-hidden="true" />
                      {lastSeenText(runner)}
                      {runner.rVersion ? ` · R ${runner.rVersion}` : ''}
                    </p>
                  </div>
                  {runner.isDefault
                    ? <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">Default</span>
                    : <button type="button" className="btn btn-secondary px-3 py-1.5 text-xs" onClick={() => makeDefault(runner.id)}>Use for new analyses</button>}
                  <button type="button" className="btn btn-ghost px-2 py-1.5" aria-label={`Disconnect ${runner.name}`} title="Disconnect" onClick={() => remove(runner)}>
                    <Trash2 size={16} />
                  </button>
                </li>
              ))}
              {!serverRuns && state.runners.length === 0 && (
                <li className="px-4 py-3 text-sm text-textMuted">No computers connected yet.</li>
              )}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-border bg-surface p-5 shadow-sm lg:p-6">
          <h3 className="font-semibold text-text">{connectingOwn ? 'Connecting this computer' : pendingCode ? 'Approve this computer' : 'Connect a computer'}</h3>
          {connectingOwn ? null : pendingCode ? (
            <p className="mt-1 text-sm leading-6 text-textMuted">Check that the code matches the one on the computer, then click Connect.</p>
          ) : (
            <p className="mt-1 text-sm leading-6 text-textMuted">
              {inDesktopApp
                ? <>Choose <strong className="font-semibold text-text">This computer…</strong> from the app menu to run analyses here.</>
                : <>Open the desktop app on that computer and choose <strong className="font-semibold text-text">This computer…</strong> from the {APP_NAME} menu at the top.</>}
            </p>
          )}
          {!pendingCode && (
            <details className="mt-3 text-sm">
              <summary className="w-fit cursor-pointer text-textMuted hover:text-text">No desktop app? Connect with a terminal command</summary>
              <ol className="mt-2 list-decimal space-y-1 pl-5 leading-6 text-textMuted">
                <li>
                  On the computer that should run analyses, <a href="/api/runners/download" download className="font-semibold text-primary underline">download the runner</a> and
                  unpack it. It needs Node.js 20 or later and R with the Seurat packages.
                </li>
                <li>In the unpacked <code className="rounded bg-background px-1">cairn-runner</code> folder, run <code className="rounded bg-background px-1 break-all">node cairn-runner.cjs pair --server {window.location.origin}</code>.</li>
                <li>That command prints a code (like ABCD-1234). Type it into the Code box below, press Connect, then start the runner with <code className="rounded bg-background px-1">node cairn-runner.cjs start</code>.</li>
              </ol>
              {codeForm}
            </details>
          )}
          {pendingCode && !connectingOwn && codeForm}
          {pairing.message && (
            <p role="status" className={`mt-3 flex items-center gap-2 text-sm ${pairing.phase === 'error' ? 'text-danger' : pairing.phase === 'success' ? 'text-success' : 'text-textMuted'}`}>
              {pairing.phase === 'success' && <CheckCircle2 size={16} />}
              {pairing.message}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
