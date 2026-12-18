'use strict';

const { name: APP_NAME } = require('../shared/brand.json');

const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, screen, shell, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createSshConnectionManager } = require('./sshConnection.cjs');
const { createSshTunnel, createHttpsConnectProxy, disposeOwnedTunnels } = require('./sshTunnel.cjs');
const { unlockNativeIdentity } = require('./sshCredentials.cjs');
const { installComputer } = require('./computerShell.cjs');
const { createBuiltInServer } = require('./builtInServer.cjs');
const { prepareLocalR } = require('./localSetup.cjs');
const { findRscript } = require('./rSetup.cjs');
const packageMetadata = require('../package.json');
const { isAllowedNavigation, normalizeServerUrl, verifyServiceCompatibility,
  normalizeTargetProfile, normalizeTargetSettings, profileForServerUrl,
  targetServiceIdentity, targetSessionPartition, BUILT_IN_PROFILE } = require('./desktopConfig.cjs');

const SETTINGS_FILE = 'desktop-settings.json';
const SETUP_FILE = path.join(__dirname, 'setup.html');
const SETUP_URL = pathToFileURL(SETUP_FILE).href;
let mainWindow = null;
let setupWindow = null;
let serverUrl = null;
let connectedProfile = null;
let connectedRuntime = null;
let settings = normalizeTargetSettings(null);
let settingsWarning = null;
let changingTarget = false;
let starting = true;
let sshManager = null;
let computer = null;
let builtIn = null;
let builtInStatus = null;
// Started from the sign-in item: run analyses from the tray without a window.
const startHidden = process.argv.includes('--hidden');
const selectedIdentities = new Set();
const sshVerificationVersions = new Map();
const windowTargets = new Map();
const pendingConnections = new Map();
const userDataOverride = app.commandLine.getSwitchValue('user-data-dir');
if (userDataOverride) app.setPath('userData', path.resolve(userDataOverride));
// One copy per profile: a second launch (the Start menu shortcut while the app
// sits in the tray) shows the running window instead of starting a second
// runner on the same files.
let openApp = null;
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
else app.on('second-instance', () => openApp?.());

// Plotly needs a usable WebGL renderer for large and three-dimensional views.
app.commandLine.appendSwitch('enable-webgl');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

function settingsPath() { return path.join(app.getPath('userData'), SETTINGS_FILE); }

async function readTargetSettings() {
  try {
    const saved = JSON.parse(await fs.readFile(settingsPath(), 'utf8'));
    settings = normalizeTargetSettings(saved);
    if (saved.serverUrl) await writeTargetSettings(settings);
  } catch (error) {
    if (error.code !== 'ENOENT') settingsWarning = 'Saved connection settings could not be read. Add or correct a target to continue.';
  }
}

async function writeTargetSettings(next) {
  const normalized = normalizeTargetSettings(next);
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(settingsPath() + '.tmp', JSON.stringify(normalized, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await fs.rename(settingsPath() + '.tmp', settingsPath());
  settings = normalized;
  settingsWarning = null;
}

function targetSummary(profile, status = 'connected', runtime = null) {
  if (!profile) return null;
  if (runtime) status = runtime.state;
  return { id: profile.id, name: profile.name, kind: profile.kind,
    endpoint: profile.endpoint || null, serviceIdentity: runtime?.serviceIdentity || targetServiceIdentity(profile), status,
    serviceCompatibility: runtime?.compatibility || null,
    ...(profile.kind === 'ssh' ? { sshAuthentication: runtime?.authentication || sshManager?.status(profile) || null,
      ...(runtime ? { sshTunnel: { state: runtime.state, connectedAt: runtime.tunnel?.connectedAt || null, message: runtime.message || null } } : {}) } : {}) };
}

function currentTarget() {
  if (connectedProfile) return targetSummary(connectedProfile, 'connected', connectedRuntime);
  const selected = settings.profiles.find(profile => profile.id === settings.selectedProfileId);
  return targetSummary(selected, selected?.kind === 'ssh' ? 'configuration_only' : 'disconnected');
}

function createWindow({ profile = null, parent = null, runtime = null } = {}) {
  const isSetup = !profile;
  // Fit the screen the window opens on: a 1440x960 window is taller than a
  // laptop at 125% scaling, which hides the end of the sidebar.
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fit = (wanted, available, minimum) => Math.max(Math.min(wanted, available), Math.min(minimum, available));
  const window = new BrowserWindow({
    width: fit(isSetup ? 760 : 1440, area.width, isSetup ? 600 : 1024),
    height: fit(isSetup ? 900 : 960, area.height, 600),
    minWidth: Math.min(isSetup ? 600 : 1024, area.width), minHeight: Math.min(600, area.height),
    show: false, ...(parent ? { parent, modal: true } : {}),
    backgroundColor: '#f3f4f6', title: APP_NAME,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      partition: profile ? runtime?.partition || targetSessionPartition(profile) : 'cairn-target-setup' },
  });
  windowTargets.set(window.webContents.id, { window, profile, runtime });
  const allowedNavigation = url => isSetup ? url === SETUP_URL : isAllowedNavigation(url, profile.endpoint);
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
        void shell.openExternal(parsed.toString()).catch(() => {});
      }
    } catch { /* Unsupported links remain inside the navigation boundary. */ }
    return { action: 'deny' };
  });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  for (const eventName of ['will-navigate', 'will-redirect']) {
    window.webContents.on(eventName, (event, url) => { if (!allowedNavigation(url)) event.preventDefault(); });
  }
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const contentsId = window.webContents.id;
  window.on('closed', () => {
    sshVerificationVersions.set(contentsId, (sshVerificationVersions.get(contentsId) || 0) + 1);
    sshManager?.cancel(contentsId);
    pendingConnections.get(contentsId)?.abort();
    windowTargets.delete(contentsId);
    if (runtime && ![...windowTargets.values()].some(entry => entry.runtime === runtime)) void disposeRuntime(runtime);
    sshVerificationVersions.delete(contentsId);
    if (mainWindow === window) mainWindow = null;
    if (setupWindow === window) setupWindow = null;
  });
  return window;
}

async function showSetup() {
  if (setupWindow && !setupWindow.isDestroyed()) { setupWindow.show(); setupWindow.focus(); return; }
  setupWindow = createWindow({ parent: connectedProfile ? mainWindow : null });
  if (!mainWindow) mainWindow = setupWindow;
  await setupWindow.loadFile(SETUP_FILE);
  setupWindow.show();
}

function assertTrustedFrame(event, { setupOnly = false } = {}) {
  const entry = windowTargets.get(event.sender.id);
  if (!entry || event.senderFrame !== event.sender.mainFrame) throw new Error('This action is available only in the desktop connection settings.');
  const frameUrl = event.senderFrame.url;
  if (!entry.profile) {
    if (frameUrl !== SETUP_URL) throw new Error('The connection settings page is unavailable.');
  } else if (setupOnly || !isAllowedNavigation(frameUrl, entry.profile.endpoint)) {
    throw new Error('Edit target profiles through the desktop connection settings.');
  }
  return entry;
}

async function changeSettings(action) {
  if (changingTarget) throw new Error('Another connection change is in progress. Wait a moment and try again.');
  changingTarget = true;
  try { return await action(); } finally {
    changingTarget = false;
    if (!starting && process.platform !== 'darwin' && BrowserWindow.getAllWindows().length === 0) app.quit();
  }
}

async function saveProfile(value) {
  const profile = normalizeTargetProfile(value);
  const previous = settings.profiles.find(saved => saved.id === profile.id);
  if (previous && JSON.stringify(previous) !== JSON.stringify(profile)) sshManager?.invalidate(profile.id);
  if (profile.ssh?.identityFile && !selectedIdentities.has(profile.ssh.identityFile)
      && !settings.profiles.some(saved => saved.ssh?.identityFile === profile.ssh.identityFile)) {
    throw new Error('Choose the identity reference through the native file picker.');
  }
  const profiles = settings.profiles.filter(existing => existing.id !== profile.id);
  profiles.push(profile);
  await writeTargetSettings({ ...settings, profiles,
    selectedProfileId: settings.selectedProfileId || profile.id });
  return profile;
}

async function openProfile(id, scope) {
  const profile = settings.profiles.find(item => item.id === id);
  if (!profile) throw new Error('Choose a saved target profile.');
  return connectProfile(profile, settings, scope);
}

function publishTargetStatus(runtime) {
  for (const entry of windowTargets.values()) if (entry.runtime === runtime && !entry.window.isDestroyed()) {
    entry.window.webContents.send('desktop:target-status', targetSummary(entry.profile, 'connected', runtime));
  }
}
async function disposeRuntime(runtime, message = null) {
  if (!runtime) return;
  const firstDisposal = !runtime.disposed;
  runtime.disposed = true; runtime.state = 'disconnected';
  if (message) runtime.message = message;
  if (runtime.authentication) runtime.authentication = { ...runtime.authentication, applicationConnected: false };
  if (firstDisposal) {
    runtime.session?.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (_details, callback) => callback({ cancel: true }));
    publishTargetStatus(runtime);
  }
  // A later reconnect may reuse this partition. Repeated cleanup of its old
  // window must not replace the new request boundary or close its sockets.
  await Promise.allSettled([runtime.proxy?.dispose(), runtime.tunnel?.dispose(),
    firstDisposal ? runtime.session?.closeAllConnections() : undefined, runtime.lease?.dispose()]);
}
async function verifyRuntimeCompatibility(profile, runtime, signal) {
  const compatibility = await verifyServiceCompatibility(profile.endpoint, { signal, fetchImpl: async (url, options) => {
    try { return await runtime.session.fetch(String(url), options); }
    catch (error) {
      if (/ERR_CERT_|certificate/i.test(error.message)) throw Object.assign(new Error('The HTTPS certificate was rejected. Use the original certificate hostname and a valid certificate trusted by this computer.'), { code: 'DESKTOP_TLS_REJECTED' });
      throw error;
    }
  } });
  if (runtime.disposed || signal.aborted) throw new Error(runtime.message || 'The connection was canceled.');
  runtime.compatibility = compatibility;
}
function installRequestBoundary(profile, runtime) {
  const endpoint = new URL(profile.endpoint);
  const protocols = endpoint.protocol === 'https:' ? ['https:', 'wss:'] : ['http:', 'ws:'];
  runtime.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let allowed = false;
    try { const url = new URL(details.url); allowed = !runtime.disposed && protocols.includes(url.protocol)
      && url.host === endpoint.host; } catch { /* Keep malformed requests inside the boundary. */ }
    callback({ cancel: !allowed });
  });
}
async function prepareDirectRuntime(profile, signal) {
  const partition = targetSessionPartition(profile);
  if (connectedRuntime?.state === 'connected' && connectedRuntime.partition === partition) {
    await verifyRuntimeCompatibility(profile, connectedRuntime, signal); return connectedRuntime;
  }
  const runtime = { partition, serviceIdentity: targetServiceIdentity(profile), state: 'connecting', disposed: false,
    session: session.fromPartition(partition) };
  try {
    installRequestBoundary(profile, runtime);
    await runtime.session.closeAllConnections();
    await runtime.session.setProxy({ mode: 'direct' });
    await verifyRuntimeCompatibility(profile, runtime, signal);
    runtime.state = 'connected'; return runtime;
  } catch (error) { await disposeRuntime(runtime); throw error; }
}
async function prepareRuntime(profile, scope, signal) {
  const lease = await sshManager.prepareLease(profile, scope);
  const runtime = { lease, partition: targetSessionPartition(profile, lease.status),
    serviceIdentity: targetServiceIdentity(profile, lease.status), authentication: lease.status, state: 'connecting', disposed: false };
  if (connectedRuntime?.state === 'connected' && connectedRuntime.partition === runtime.partition) {
    await lease.dispose(); await verifyRuntimeCompatibility(profile, connectedRuntime, signal); return connectedRuntime;
  }
  try {
    runtime.tunnel = await createSshTunnel(lease, { signal, onLost: error => { void disposeRuntime(runtime, error.message); } });
    if (runtime.disposed || signal.aborted) throw new Error(runtime.message || 'SSH connection was canceled.');
    runtime.proxy = await createHttpsConnectProxy({ endpoint: profile.endpoint, forwardPort: runtime.tunnel.port });
    if (runtime.disposed || signal.aborted) throw new Error('SSH connection was canceled.');
    runtime.session = session.fromPartition(runtime.partition);
    installRequestBoundary(profile, runtime);
    await runtime.session.closeAllConnections();
    await runtime.session.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:' + runtime.proxy.port, proxyBypassRules: '<-loopback>' });
    await verifyRuntimeCompatibility(profile, runtime, signal);
    if (runtime.disposed || signal.aborted) throw new Error(runtime.message || 'SSH connection was canceled.');
    runtime.state = 'connected'; runtime.authentication = { ...runtime.authentication, applicationConnected: true }; return runtime;
  } catch (error) { await disposeRuntime(runtime); throw error; }
}
// The app's own server, database and R (desktop/builtInServer.cjs). In a
// packaged app they ship as resources/server and resources/postgres; from a
// source checkout the repository itself is the server and
// npm run desktop:prepare puts PostgreSQL in build/postgres.
function builtInServer() {
  if (builtIn) return builtIn;
  const repo = path.join(__dirname, '..');
  builtIn = createBuiltInServer({
    dataDir: path.join(app.getPath('userData'), 'built-in'),
    serverRoot: app.isPackaged ? path.join(process.resourcesPath, 'server') : repo,
    postgresDir: process.env.CAIRN_POSTGRES_DIR
      || (app.isPackaged ? path.join(process.resourcesPath, 'postgres') : path.join(repo, 'build', 'postgres')),
    findRscript: () => findRscript(),
    onStatus: message => publishBuiltInStatus({ state: 'starting', message }),
    onExit: error => {
      publishBuiltInStatus({ state: 'stopped', message: error.message });
      if (connectedProfile?.kind !== 'builtin' || app.isQuitting) return;
      void disposeRuntime(connectedRuntime, error.message);
      connectedProfile = null; connectedRuntime = null;
      settingsWarning = error.message;
      void showSetup();
    },
  });
  return builtIn;
}
function publishBuiltInStatus(status) {
  builtInStatus = status;
  for (const entry of windowTargets.values()) if (!entry.profile && !entry.window.isDestroyed()) {
    entry.window.webContents.send('desktop:built-in-status', status);
  }
}
async function startBuiltIn(profile) {
  publishBuiltInStatus({ state: 'starting', message: 'Starting…' });
  try {
    const { url } = await builtInServer().start();
    publishBuiltInStatus({ state: 'running', message: null });
    return normalizeTargetProfile({ ...profile, endpoint: url });
  } catch (error) {
    publishBuiltInStatus({ state: 'failed', message: error.message });
    throw error;
  }
}

async function connectProfile(profile, nextSettings = settings, scope = 'startup') {
  if (profile.kind === 'ssh' && !profile.endpoint) throw new Error('Add the original HTTPS application address to open the project service through SSH.');
  const controller = new AbortController(); pendingConnections.set(scope, controller);
  let runtime = null, candidate = null;
  try {
    if (profile.kind === 'builtin') profile = await startBuiltIn(profile);
    if (profile.kind === 'ssh') runtime = await prepareRuntime(profile, scope, controller.signal);
    else runtime = await prepareDirectRuntime(profile, controller.signal);
    if (controller.signal.aborted) throw new Error('The connection was canceled.');
    if (runtime && runtime === connectedRuntime) {
      await writeTargetSettings({ ...nextSettings, selectedProfileId: profile.id });
      connectedProfile = profile;
      for (const entry of windowTargets.values()) if (entry.runtime === runtime) entry.profile = profile;
      publishTargetStatus(runtime); mainWindow?.show(); mainWindow?.focus();
      if (setupWindow && setupWindow !== mainWindow) setupWindow.destroy();
      computer?.setServer(['ssh', 'builtin'].includes(profile.kind) ? null : profile.endpoint);
      return targetSummary(profile, 'connected', runtime);
    }
    candidate = createWindow({ profile, runtime });
    await candidate.loadURL(profile.endpoint);
    if (controller.signal.aborted || runtime?.disposed) throw new Error(runtime?.message || 'The connection was canceled.');
    await writeTargetSettings({ ...nextSettings, selectedProfileId: profile.id });
  } catch (error) {
    candidate?.destroy();
    if (runtime !== connectedRuntime) await disposeRuntime(runtime);
    throw error;
  } finally { pendingConnections.delete(scope); }
  // Another target replaces the built-in server, which then stops.
  if (profile.kind !== 'builtin' && connectedProfile?.kind === 'builtin') void builtIn?.stop();
  const previousMain = mainWindow;
  const previousSetup = setupWindow;
  mainWindow = candidate;
  serverUrl = profile.endpoint;
  connectedProfile = profile;
  connectedRuntime = runtime;
  setupWindow = null;
  computer?.keepRunningOnClose(candidate);
  // Analyses run here only when this computer can reach the server directly.
  computer?.setServer(['ssh', 'builtin'].includes(profile.kind) ? null : profile.endpoint);
  if (!(startHidden && starting && computer?.hasTray())) candidate.show();
  if (previousSetup && previousSetup !== candidate && !previousSetup.isDestroyed()) previousSetup.destroy();
  if (previousMain && previousMain !== previousSetup && previousMain !== candidate && !previousMain.isDestroyed()) previousMain.destroy();
  return targetSummary(profile, 'connected', runtime);
}

async function openServer(value) {
  const endpoint = normalizeServerUrl(value);
  const existing = settings.profiles.find(item => item.endpoint === endpoint);
  const profile = existing || profileForServerUrl(endpoint, 'Configured server');
  const nextSettings = existing ? settings : { ...settings, profiles: [...settings.profiles, profile] };
  return (await connectProfile(profile, nextSettings)).endpoint;
}

function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: APP_NAME, submenu: [
      { label: 'This computer…', click: () => computer?.showComputer() },
      { label: 'Change server…', click: () => showSetup() },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: `About ${APP_NAME}`, click: () => dialog.showMessageBox(mainWindow, {
      type: 'info', title: `About ${APP_NAME}`, message: APP_NAME,
      detail: 'Version ' + app.getVersion()
        + (packageMetadata.cairnDesktop?.buildCommit ? ` (build ${packageMetadata.cairnDesktop.buildCommit})` : '')
        + '\nCollaborative transcriptomic analysis workbench',
      buttons: ['OK'], defaultId: 0,
    }) }] },
  ]));
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  app.setAppUserModelId('org.cairn.workbench');
  await readTargetSettings();
  sshManager = createSshConnectionManager({ knownHostsFile: path.join(app.getPath('userData'), 'ssh_known_hosts') });
  openApp = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show(); mainWindow.focus();
    } else if (connectedProfile) openProfile(connectedProfile.id).catch(() => showSetup());
    else showSetup();
  };
  computer = installComputer({ app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, Notification,
    getMainWindow: () => (mainWindow && mainWindow !== setupWindow ? mainWindow : null), openApp });
  ipcMain.handle('desktop:pending-pair-code', event => {
    const entry = assertTrustedFrame(event);
    return entry.profile ? computer.runner.pendingPairCode(entry.profile.endpoint) : null;
  });
  ipcMain.handle('desktop:get-server-url', event => {
    const entry = assertTrustedFrame(event);
    return entry.profile?.endpoint || serverUrl;
  });
  ipcMain.handle('desktop:get-current-target', event => {
    const entry = assertTrustedFrame(event);
    return entry.profile ? targetSummary(entry.profile, 'connected', entry.runtime) : currentTarget();
  });
  ipcMain.handle('desktop:get-target-profiles', event => {
    assertTrustedFrame(event, { setupOnly: true });
    return { ...settings, currentTarget: currentTarget(), warning: settingsWarning,
      sshStatuses: Object.fromEntries(settings.profiles.filter(profile => profile.kind === 'ssh').map(profile => [profile.id, sshManager.status(profile)])) };
  });
  ipcMain.handle('desktop:choose-ssh-identity', async event => {
    assertTrustedFrame(event, { setupOnly: true });
    const choice = await dialog.showOpenDialog(setupWindow, { title: 'Choose OpenSSH identity reference', properties: ['openFile'] });
    const identityFile = choice.canceled ? null : choice.filePaths[0];
    if (identityFile) selectedIdentities.add(identityFile);
    return identityFile;
  });
  ipcMain.handle('desktop:verify-ssh-target', (event, value) => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(async () => {
      const version = (sshVerificationVersions.get(event.sender.id) || 0) + 1;
      sshVerificationVersions.set(event.sender.id, version);
      const profile = await saveProfile(value);
      assertTrustedFrame(event, { setupOnly: true });
      if (sshVerificationVersions.get(event.sender.id) !== version) throw new Error('SSH verification was canceled.');
      return sshManager.verify(profile, event.sender.id);
    });
  });
  ipcMain.handle('desktop:confirm-ssh-host', (event, challengeId, fingerprint) => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(() => sshManager.confirm(challengeId, fingerprint, event.sender.id));
  });
  ipcMain.handle('desktop:cancel-ssh-verification', event => {
    assertTrustedFrame(event, { setupOnly: true });
    sshVerificationVersions.set(event.sender.id, (sshVerificationVersions.get(event.sender.id) || 0) + 1);
    pendingConnections.get(event.sender.id)?.abort();
    sshManager.cancel(event.sender.id); return true;
  });
  ipcMain.handle('desktop:open-ssh-host-trust', async event => {
    assertTrustedFrame(event, { setupOnly: true });
    const filename = path.join(app.getPath('userData'), 'ssh_known_hosts');
    await fs.mkdir(path.dirname(filename), { recursive: true });
    const handle = await fs.open(filename, 'a', 0o600); await handle.close();
    shell.showItemInFolder(filename); return true;
  });
  ipcMain.handle('desktop:unlock-ssh-identity', async (event, identityFile) => {
    assertTrustedFrame(event, { setupOnly: true });
    if (!selectedIdentities.has(identityFile) && !settings.profiles.some(profile => profile.ssh?.identityFile === identityFile)) {
      throw new Error('Choose an identity reference first.');
    }
    return unlockNativeIdentity(identityFile, { showInstructions: options => dialog.showMessageBox(setupWindow, options) });
  });
  ipcMain.handle('desktop:save-target-profile', (event, value) => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(() => saveProfile(value));
  });
  ipcMain.handle('desktop:connect-target-profile', (event, id) => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(() => openProfile(id, event.sender.id));
  });
  ipcMain.handle('desktop:save-and-connect-target-profile', (event, value) => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(async () => {
      const profile = normalizeTargetProfile(value);
      if (profile.ssh?.identityFile && !selectedIdentities.has(profile.ssh.identityFile)
          && !settings.profiles.some(saved => saved.ssh?.identityFile === profile.ssh.identityFile)) throw new Error('Choose the identity reference through the native file picker.');
      const profiles = [...settings.profiles.filter(existing => existing.id !== profile.id), profile];
      return connectProfile(profile, { ...settings, profiles }, event.sender.id);
    });
  });
  ipcMain.handle('desktop:remove-target-profile', (event, id) => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(async () => {
      if (!settings.profiles.some(profile => profile.id === id)) throw new Error('Choose a saved target profile.');
      if (connectedProfile?.id === id) throw new Error('Connect to another target before removing the current connection.');
      await writeTargetSettings({ ...settings, profiles: settings.profiles.filter(profile => profile.id !== id),
        selectedProfileId: settings.selectedProfileId === id ? null : settings.selectedProfileId });
      sshManager.invalidate(id);
      return true;
    });
  });
  ipcMain.handle('desktop:use-built-in', event => {
    const { window } = assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(async () => {
      const alreadyRunning = Boolean(builtIn?.url);
      try {
        const ready = await prepareLocalR({
          progress: message => publishBuiltInStatus({ state: 'starting', message }),
          ask: async options => {
            if (window.isDestroyed()) return 2;
            const { response } = await dialog.showMessageBox(window, {
              type: 'question', title: 'Set up local analysis', defaultId: 0, cancelId: 2, ...options,
            });
            return response;
          },
          openDownload: url => shell.openExternal(url),
        });
        if (!ready || window.isDestroyed()) {
          publishBuiltInStatus(null);
          return;
        }
      } catch (error) {
        publishBuiltInStatus({ state: 'failed', message: error.message });
        throw error;
      }
      if (alreadyRunning && connectedProfile?.kind === 'builtin') {
        publishBuiltInStatus({ state: 'running', message: null });
        if (!window.isDestroyed()) window.close();
        return;
      }
      const profile = settings.profiles.find(item => item.kind === 'builtin') || BUILT_IN_PROFILE;
      const profiles = [...settings.profiles.filter(item => item.id !== profile.id), profile];
      return connectProfile(profile, { ...settings, profiles }, event.sender.id);
    });
  });
  ipcMain.handle('desktop:get-built-in-status', event => { assertTrustedFrame(event, { setupOnly: true }); return builtInStatus; });
  ipcMain.handle('desktop:open-built-in-data', async event => {
    assertTrustedFrame(event);
    const folder = path.join(app.getPath('userData'), 'built-in');
    await fs.mkdir(folder, { recursive: true });
    return shell.openPath(folder);
  });
  ipcMain.handle('desktop:open-target-settings', event => { assertTrustedFrame(event); return showSetup(); });
  ipcMain.handle('desktop:disconnect-target', event => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(async () => { await disposeRuntime(connectedRuntime, 'The SSH tunnel was disconnected in execution target settings.'); return currentTarget(); });
  });
  ipcMain.handle('desktop:configure-server', (event, value) => {
    assertTrustedFrame(event, { setupOnly: true });
    return changeSettings(() => openServer(value));
  });
  ipcMain.handle('desktop:open-external', async (event, value) => {
    assertTrustedFrame(event);
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Only public web links can be opened.');
    await shell.openExternal(url.toString());
  });
  installMenu();
  const configuredUrl = process.env.CAIRN_DESKTOP_URL || packageMetadata.cairnDesktop?.defaultServerUrl;
  try {
    if (configuredUrl) { await openServer(configuredUrl); return; }
    if (settings.selectedProfileId) {
      const selected = settings.profiles.find(profile => profile.id === settings.selectedProfileId);
      if (selected?.kind === 'ssh' && !selected.endpoint) { await showSetup(); return; }
      // Starting the built-in server takes a few seconds; the setup window
      // shows its progress and closes when the app opens.
      if (selected?.kind === 'builtin' && !startHidden) await showSetup();
      await openProfile(settings.selectedProfileId); return;
    }
  } catch (error) {
    settingsWarning = ['DESKTOP_TLS_REJECTED', 'DESKTOP_SERVICE_UPGRADE_REQUIRED', 'DESKTOP_SERVICE_INVALID',
      'DESKTOP_SERVICE_REJECTED', 'DESKTOP_SERVICE_TIMEOUT', 'DESKTOP_SERVICE_UNREACHABLE'].includes(error?.code)
      ? error.message : /^BUILTIN_/.test(error?.code || '') ? error.message
        : 'The selected target could not be connected. Check its settings or choose another target.';
  }
  await showSetup();
}).finally(() => { starting = false; });

app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !starting && !changingTarget) app.quit(); });
let builtInStopped = false;
app.on('before-quit', event => {
  app.isQuitting = true;
  // The database and the server stop before the app exits, so the next start
  // finds a cleanly shut down database.
  if (builtIn && !builtInStopped) {
    event.preventDefault();
    builtInStopped = true;
    void builtIn.stop().finally(() => app.quit());
    return;
  }
  computer?.dispose();
  for (const controller of pendingConnections.values()) controller.abort();
  disposeOwnedTunnels();
  void disposeRuntime(connectedRuntime); sshManager?.dispose();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    if (connectedProfile) openProfile(connectedProfile.id).catch(() => showSetup());
    else showSetup();
  }
});
