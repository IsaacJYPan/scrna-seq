'use strict';

// Runs analyses on this computer from inside the desktop app. It keeps the
// bundled runner script running with Electron's own Node, so people do not
// install Node, and walks through the one-time setup: find R, install the R
// packages, connect this computer to the server, then start.
//
// State is a single object the status window renders; every change is
// reported through onChange.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChildProcess, spawn, spawnSync } = require('node:child_process');
const rSetup = require('./rSetup.cjs');

const EVENT_PREFIX = '@@cairn ';
const R_DOWNLOAD_URL = rSetup.downloadUrl();
const LOG_LINES = 300;

function createLocalRunner({
  runnerScript, rBackendDir, homeDir, nodePath = process.execPath, baseEnv = process.env,
  onChange = () => {}, openPairPage = () => {}, findRscript, spawnImpl = spawn, rTools = rSetup,
}) {
  let state = { phase: 'idle', server: null };
  let child = null;
  let childKind = null;
  let wantRunning = false;
  let restartTimer = null;
  let restartDelay = 2000;
  let rscript = null;
  const logLines = [];

  function set(patch) {
    state = { ...state, ...patch };
    onChange(snapshot());
  }

  function snapshot() {
    return { ...state, computerName: os.hostname() };
  }

  function appendLog(line) {
    logLines.push(line);
    if (logLines.length > LOG_LINES) logLines.shift();
    try {
      fs.mkdirSync(homeDir, { recursive: true });
      fs.appendFileSync(path.join(homeDir, 'runner.log'), `${new Date().toISOString()} ${line}\n`);
    } catch { /* the log is a convenience */ }
  }

  function readConfig() {
    try { return JSON.parse(fs.readFileSync(path.join(homeDir, 'runner.json'), 'utf8')); } catch { return null; }
  }

  function pairedFor(server) {
    const config = readConfig();
    return Boolean(config?.runnerToken && config.server === server);
  }

  function childEnv() {
    return {
      ...baseEnv,
      ELECTRON_RUN_AS_NODE: '1',
      CAIRN_RUNNER_HOME: homeDir,
      CAIRN_R_BACKEND: rBackendDir,
      ...(rscript ? { RSCRIPT_PATH: rscript } : {}),
    };
  }

  function runChild(kind, args, onEvent) {
    stopChild();
    childKind = kind;
    const proc = spawnImpl(nodePath, [runnerScript, ...args, '--events'], {
      env: childEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = proc;
    let lastError = null;
    let pending = '';
    const onData = (chunk) => {
      pending += chunk.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) {
        if (line.startsWith(EVENT_PREFIX)) {
          let event = null;
          try { event = JSON.parse(line.slice(EVENT_PREFIX.length)); } catch { /* ignore */ }
          if (event?.event === 'error') lastError = event;
          if (event) onEvent(event);
        } else if (line.trim()) appendLog(line);
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    return new Promise((resolve) => {
      proc.on('error', () => { if (child === proc) child = null; resolve({ code: -1, lastError: { code: 'RUNNER_START_FAILED', message: 'The runner could not be started.' } }); });
      proc.on('exit', (code) => { if (child === proc) { child = null; childKind = null; } resolve({ code, lastError }); });
    });
  }

  function stopChild() {
    if (!child) return;
    const proc = child; child = null; childKind = null;
    // On Windows stopping the runner alone would leave the R it started running.
    if (process.platform === 'win32' && proc instanceof ChildProcess && proc.pid && proc.exitCode === null) {
      const result = spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      if (result.status === 0) return;
    }
    proc.kill();
  }

  async function check() {
    if (!state.server) return set({ phase: 'idle' });
    set({ phase: 'checking', message: null });
    rscript = findRscript();
    let result;
    try {
      result = await rTools.checkR(rscript || 'Rscript');
    } catch (error) {
      return set({ phase: 'needs-r', message: error.code === 'R_NOT_FOUND' ? 'R is not installed on this computer.' : 'R could not be started on this computer.', downloadUrl: R_DOWNLOAD_URL });
    }
    if (result.tooOld) {
      return set({ phase: 'needs-r', rVersion: result.version, message: `R ${result.version} is too old. Install R ${rTools.MIN_R_VERSION} or later.`, downloadUrl: R_DOWNLOAD_URL });
    }
    set({ rVersion: result.version, missing: result.missing, extraMissing: result.extraMissing || [], unavailable: result.unavailable || [] });
    if (result.missing.length) return set({ phase: 'needs-packages', message: null });
    if (!pairedFor(state.server)) return set({ phase: 'needs-pairing', message: null });
    return start();
  }

  async function start() {
    if (!state.server || !pairedFor(state.server)) return check();
    wantRunning = true;
    clearTimeout(restartTimer);
    set({ phase: 'starting', message: null });
    const proc = runChild('start', ['start'], (event) => {
      if (event.event === 'ready') { restartDelay = 2000; set({ phase: 'online', name: event.name, message: null }); }
      else if (event.event === 'reconnecting') set({ phase: 'reconnecting', message: 'The server cannot be reached. Retrying…' });
      else if (event.event === 'r-restarting') set({ phase: 'starting', message: `R stopped${event.reason ? ` (${event.reason})` : ''} and is restarting.` });
    });
    const { lastError } = await proc;
    if (!wantRunning || childKind) return undefined;
    if (lastError?.code === 'RUNNER_REVOKED' || lastError?.code === 'NOT_PAIRED') {
      wantRunning = false;
      try { fs.unlinkSync(path.join(homeDir, 'runner.json')); } catch { /* already gone */ }
      return set({ phase: 'needs-pairing', message: 'This computer was disconnected in the app. Connect it again to run analyses here.' });
    }
    if (lastError?.code === 'R_NOT_FOUND') { wantRunning = false; return check(); }
    // R itself keeps failing: retrying will not help, so say why and wait.
    if (lastError?.code === 'R_START_CRASHED' || lastError?.code === 'R_START_TIMEOUT') {
      wantRunning = false;
      const reason = String(lastError.message || '').split(' Its last output:')[0];
      return set({ phase: 'r-failed', message: `${reason} R's last output is in the log.` });
    }
    // Anything else (server down at start, R crashed during start): retry with backoff.
    const delay = restartDelay;
    restartDelay = Math.min(restartDelay * 2, 60000);
    set({ phase: 'error', message: lastError?.code === 'SERVER_UNREACHABLE'
      ? 'The server cannot be reached. Retrying…'
      : 'Analyses stopped unexpectedly. Restarting…' });
    restartTimer = setTimeout(() => { if (wantRunning) start(); }, delay);
    return undefined;
  }

  async function pair() {
    if (!state.server) return;
    wantRunning = false;
    clearTimeout(restartTimer);
    set({ phase: 'pairing', pairCode: null, message: null });
    const { lastError } = await runChild('pair', ['pair', '--server', state.server, '--name', os.hostname()], (event) => {
      if (event.event === 'pair-code') { set({ pairCode: event.userCode }); openPairPage(event.url); }
      if (event.event === 'paired') set({ name: event.name, pairCode: null });
    });
    if (childKind) return;
    if (pairedFor(state.server)) { start(); return; }
    if (state.phase !== 'pairing') return; // cancelled
    set({ phase: 'needs-pairing', pairCode: null,
      message: lastError?.code === 'PAIR_EXPIRED' ? 'The connection code expired. Try again.' : 'This computer could not be connected. Try again.' });
  }

  // The code this computer's own runner is waiting on, so the app window signed
  // in to the same server can approve it without the code being typed. A code
  // in a link someone opened is never approved this way.
  function pendingPairCode(server) {
    if (state.phase !== 'pairing' || !state.pairCode) return null;
    try { return new URL(state.server).origin === new URL(server).origin ? state.pairCode : null; } catch { return null; }
  }

  function cancelPairing() {
    if (childKind === 'pair') stopChild();
    set({ phase: 'needs-pairing', pairCode: null, message: null });
  }

  // Leave optional analyses that may require compilers for a separate
  // installation once the runner is online.
  async function install() {
    const running = ['online', 'reconnecting', 'error'].includes(state.phase) && wantRunning;
    const wanted = running ? (state.extraMissing || []) : (state.missing || []);
    if (!wanted.length) return running ? undefined : check();
    const resume = state.phase;
    set({ phase: 'installing', progress: 'Starting the R package installer…', message: null });
    try {
      const result = await rTools.installMissing(rscript || 'Rscript', wanted, {
        onProgress: (text) => { appendLog(text); set({ progress: text }); },
      });
      set({ extraMissing: result.extraMissing || [], unavailable: result.unavailable || [] });
      if (running) {
        return set({ phase: resume, progress: null, message: result.unavailable?.length
          ? `Could not install everything for: ${result.unavailable.map((a) => a.label).join(', ')}. See the log.` : null });
      }
      if (result.stillMissing?.length) {
        return set({ phase: 'needs-packages', missing: result.stillMissing, progress: null,
          message: `Some packages could not be installed: ${result.stillMissing.join(', ')}.` });
      }
    } catch {
      if (running) return set({ phase: resume, progress: null, message: 'The R package installer stopped. Check your internet connection and try again.' });
      return set({ phase: 'needs-packages', progress: null, message: 'The R package installer stopped. Check your internet connection and try again.' });
    }
    set({ progress: null });
    return check();
  }

  function stop() {
    wantRunning = false;
    clearTimeout(restartTimer);
    stopChild();
    if (state.server) set({ phase: 'paused', message: null });
  }

  function setServer(server) {
    if (server === state.server) return;
    stop();
    state = { phase: 'idle', server };
    if (server) check(); else set({ phase: 'idle' });
  }

  function dispose() {
    wantRunning = false;
    clearTimeout(restartTimer);
    stopChild();
  }

  // The owner's choice to let their own R console code run here unconfined
  // (see cairn-runner allow-unconfined-r). Read by the runner on each run.
  function unconfinedR() { return readConfig()?.allowUnconfinedR === true; }
  function setUnconfinedR(allowed) {
    const config = readConfig();
    if (!config) return false;
    const file = path.join(homeDir, 'runner.json');
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...config, allowUnconfinedR: allowed === true }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return unconfinedR();
  }

  return {
    status: snapshot, setServer, check, start, stop, pair, pendingPairCode, cancelPairing, install, dispose, unconfinedR, setUnconfinedR,
    isRunning: () => childKind === 'start',
    recentLog: () => logLines.slice(-60).join('\n'),
    logPath: () => path.join(homeDir, 'runner.log'),
  };
}

module.exports = { createLocalRunner, R_DOWNLOAD_URL };
