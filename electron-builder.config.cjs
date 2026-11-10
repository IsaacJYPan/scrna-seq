'use strict';

const publisherName = String(process.env.WINDOWS_PUBLISHER_NAME || '').trim();
const defaultServerUrl = String(process.env.CAIRN_DESKTOP_URL || '').trim();

module.exports = {
  appId: 'org.cairn.workbench',
  productName: 'Cairn',
  copyright: `Copyright © ${new Date().getFullYear()} Cairn`,
  artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
  forceCodeSigning: true,
  ...(defaultServerUrl ? {
    extraMetadata: { cairnDesktop: { defaultServerUrl } },
  } : {}),
  asar: true,
  directories: {
    output: 'release/desktop',
  },
  files: [
    'dist/**/*',
    'desktop/**/*',
    'shared/brand.json',
    'package.json',
  ],
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.svg',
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
