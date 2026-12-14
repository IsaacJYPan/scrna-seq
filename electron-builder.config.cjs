'use strict';

const publisherName = String(process.env.WINDOWS_PUBLISHER_NAME || '').trim();
const configuredServerUrl = String(process.env.CAIRN_DESKTOP_URL || '').trim();
const defaultServerUrl = configuredServerUrl
  ? require('./desktop/desktopConfig.cjs').normalizeServerUrl(configuredServerUrl) : '';
// Shown in Help → About, so a report can name the exact build.
let buildCommit = '';
try {
  buildCommit = require('child_process').execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).trim();
} catch { /* not a git checkout */ }

module.exports = {
  appId: 'org.cairn.workbench',
  productName: 'Cairn',
  copyright: `Copyright © ${new Date().getFullYear()} Cairn`,
  artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
  forceCodeSigning: true,
  ...(defaultServerUrl || buildCommit ? {
    extraMetadata: { cairnDesktop: { ...(defaultServerUrl ? { defaultServerUrl } : {}), ...(buildCommit ? { buildCommit } : {}) } },
  } : {}),
  asar: true,
  directories: {
    output: 'release/desktop',
  },
  // The app shell needs no npm packages: the pages come from the server and
  // the server's own packages are staged in resources/server.
  files: [
    'desktop/**/*',
    '!desktop/**/*.test.js',
    'shared/brand.json',
    'package.json',
    '!node_modules/**/*',
  ],
  // The server (with the runner and the R service) and PostgreSQL run outside
  // the app archive, as files Rscript and Electron's Node read directly.
  // npm run desktop:prepare stages them from git-tracked files only, so local
  // working folders (r-backend/vault, sessions, data) never reach an installer.
  extraResources: [
    { from: 'build/desktop-server', to: 'server' },
    { from: 'build/postgres', to: 'postgres' },
  ],
  // electron-builder never copies a node_modules folder from extraResources,
  // so the server's packages are added after packing (before signing).
  afterPack: './scripts/desktop-after-pack.cjs',
  // electron-builder signs the app and its nested Mach-O files, including the
  // embedded PostgreSQL binaries, with the macOS ad-hoc identity. This does
  // not require an Apple Developer certificate or notarization.
  mac: {
    target: ['dmg'],
    icon: 'build/icon.svg',
    identity: '-',
    hardenedRuntime: false,
    gatekeeperAssess: false,
    notarize: false,
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.ico',
    requestedExecutionLevel: 'asInvoker',
    verifyUpdateCodeSignature: true,
    ...(publisherName ? { publisherName: [publisherName] } : {}),
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: true,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: 'always',
    createStartMenuShortcut: true,
    shortcutName: 'Cairn',
    uninstallDisplayName: 'Cairn',
  },
};
