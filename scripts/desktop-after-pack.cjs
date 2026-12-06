'use strict';

// electron-builder hook: copies the staged server packages
// (build/desktop-server/node_modules) into resources/server, which
// extraResources cannot do because it always skips node_modules folders.

const fs = require('fs');
const path = require('path');

function resourcesDir(context) {
  if (context.electronPlatformName === 'darwin' || context.electronPlatformName === 'mas') {
    return path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  }
  return path.join(context.appOutDir, 'resources');
}

module.exports = async function afterPack(context) {
  const from = path.join(__dirname, '..', 'build', 'desktop-server', 'node_modules');
  if (!fs.existsSync(from)) throw new Error('build/desktop-server/node_modules is missing. Run npm run desktop:prepare first.');
  const to = path.join(resourcesDir(context), 'server', 'node_modules');
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
};

module.exports.resourcesDir = resourcesDir;
