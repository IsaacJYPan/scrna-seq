'use strict';

// The desktop side of running analyses on this computer: the runner process,
// the "This computer" window, the tray icon, and keeping analyses running
// when the main window is closed.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createLocalRunner, R_DOWNLOAD_URL } = require('./localRunner.cjs');
const rSetup = require('./rSetup.cjs');
const { name: APP_NAME } = require('../shared/brand.json');

const COMPUTER_FILE = path.join(__dirname, 'computer.html');
const COMPUTER_URL = pathToFileURL(COMPUTER_FILE).href;

const TRAY_LABELS = {
  idle: 'Not connected', checking: 'Checking…', 'needs-r': 'Needs R', 'needs-packages': 'Setup needed',
  installing: 'Installing R packages…', 'needs-pairing': 'Not connected', pairing: 'Connecting…',
  starting: 'Starting…', online: 'Online', reconnecting: 'Reconnecting…', error: 'Restarting…', 'r-failed': 'R could not start', paused: 'Paused',
};

// Packaged builds carry the server files (with the runner and the R
// service) as plain resources in resources/server; a development checkout
// uses the repository folders.
function resourcePaths(app) {
  const base = app.isPackaged ? path.join(process.resourcesPath, 'server') : path.join(__dirname, '..');
  return {
    runnerScript: path.join(base, 'runner', 'cairn-runner.cjs'),
    rBackendDir: path.join(base, 'r-backend'),
  };
}

function installComputer({ app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, Notification, getMainWindow, openApp }) {
  const { runnerScript, rBackendDir } = resourcePaths(app);
  let computerWindow = null;
  let tray = null;
  let notifiedBackground = false;

  const runner = createLocalRunner({
    runnerScript, rBackendDir,
    homeDir: path.join(app.getPath('userData'), 'runner'),
    findRscript: () => rSetup.findRscript() || 'Rscript',
    onChange: (status) => {
      if (computerWindow && !computerWindow.isDestroyed()) computerWindow.webContents.send('computer:status', status);
      updateTray(status);
    },
    openPairPage: (url) => {
      const main = getMainWindow();
      if (main && !main.isDestroyed()) {
        void main.loadURL(url).catch(() => {});
        main.show(); main.focus();
      }
    },
  });

  function trustedComputerFrame(event) {
    if (!computerWindow || event.sender !== computerWindow.webContents || event.senderFrame?.url !== COMPUTER_URL) {
      throw new Error('This action is available only in the This computer window.');
    }
  }

  function showComputer() {
    if (computerWindow && !computerWindow.isDestroyed()) { computerWindow.show(); computerWindow.focus(); return; }
    computerWindow = new BrowserWindow({
      width: 600, height: 520, minWidth: 460, minHeight: 420, show: false, title: 'This computer',
      backgroundColor: '#f3f4f6', autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true,
        preload: path.join(__dirname, 'computerPreload.cjs'), partition: 'cairn-computer' },
    });
    computerWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    computerWindow.webContents.on('will-navigate', (event, url) => { if (url !== COMPUTER_URL) event.preventDefault(); });
    computerWindow.on('closed', () => { computerWindow = null; });
    void computerWindow.loadFile(COMPUTER_FILE).then(() => computerWindow?.show());
  }

  const actions = {
    check: () => runner.check(),
    install: () => runner.install(),
    pair: () => runner.pair(),
    'cancel-pair': () => runner.cancelPairing(),
    start: () => runner.start(),
    pause: () => runner.stop(),
    'download-r': () => shell.openExternal(R_DOWNLOAD_URL),
    'show-log': () => {
      const file = runner.logPath();
      if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); }
      return shell.openPath(file);
    },
  };

  ipcMain.handle('computer:status', (event) => { trustedComputerFrame(event); return runner.status(); });
  ipcMain.handle('computer:act', async (event, name) => {
    trustedComputerFrame(event);
    const action = actions[name];
    if (!action) throw new Error('Unknown action.');
    // Long actions (installing, pairing) report through status updates.
    void Promise.resolve(action()).catch(() => {});
  });
  ipcMain.handle('computer:get-open-at-login', (event) => { trustedComputerFrame(event); return app.getLoginItemSettings().openAtLogin; });
  ipcMain.handle('computer:set-open-at-login', (event, value) => {
    trustedComputerFrame(event);
    app.setLoginItemSettings({ openAtLogin: Boolean(value), args: ['--hidden'] });
    return app.getLoginItemSettings().openAtLogin;
  });

  // Linux confines R by itself; elsewhere the owner may allow their own R.
  ipcMain.handle('computer:get-unconfined-r', (event) => {
    trustedComputerFrame(event);
    return { offered: process.platform !== 'linux', allowed: runner.unconfinedR() };
  });
  ipcMain.handle('computer:set-unconfined-r', (event, value) => { trustedComputerFrame(event); return runner.setUnconfinedR(Boolean(value)); });

  function trayIcon() {
    const image = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
    const retina = path.join(__dirname, 'tray@2x.png');
    if (fs.existsSync(retina)) image.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(retina) });
    return image;
  }

  function updateTray(status = runner.status()) {
    if (!tray) return;
    const label = TRAY_LABELS[status.phase] || 'Not connected';
    tray.setToolTip(`${APP_NAME}: this computer is ${label.toLowerCase()}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: openApp },
      { label: `This computer: ${label}`, click: showComputer },
      { type: 'separator' },
      { label: `Quit ${APP_NAME}`, click: () => app.quit() },
    ]));
  }

  try {
    tray = new Tray(trayIcon());
    tray.on('click', openApp);
    updateTray();
  } catch { tray = null; /* no system tray (some Linux desktops) */ }

  // Closing the main window while analyses can run here hides it to the tray
  // instead of quitting, so queued runs keep going.
  function keepRunningOnClose(window) {
    window.on('close', (event) => {
      if (app.isQuitting || !tray || !runner.isRunning()) return;
      event.preventDefault();
      window.hide();
      if (!notifiedBackground && Notification?.isSupported?.()) {
        notifiedBackground = true;
        new Notification({ title: `${APP_NAME} is still running`, body: 'Analyses keep running on this computer. Quit from the tray icon.' }).show();
      }
    });
  }

  return {
    runner, showComputer, keepRunningOnClose,
    setServer: (server) => runner.setServer(server),
    dispose: () => { runner.dispose(); tray?.destroy(); tray = null; },
    hasTray: () => Boolean(tray),
  };
}

module.exports = { installComputer, resourcePaths, COMPUTER_URL };
