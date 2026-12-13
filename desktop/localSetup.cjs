'use strict';

const rSetup = require('./rSetup.cjs');

// Only the local setup window can request this check. The app chooses both
// the download destination and the package list, never a remote renderer.
async function prepareLocalR({ ask, openDownload, progress, tools = rSetup }) {
  progress('Checking R and the packages for local analysis…');
  const rscript = tools.findRscript();
  const check = rscript && await tools.checkR(rscript).catch(() => null);
  if (!check || check.tooOld) {
    const message = check ? `R ${check.version} needs an update` : 'Cairn could not find a working installation of R';
    const response = await ask({
      message, detail: `Install R ${tools.MIN_R_VERSION} or later from CRAN, then choose “Use this computer” again. You can also open your projects without running local analyses.`,
      buttons: ['Download R', 'Open without local analysis', 'Cancel'],
    });
    if (response === 0) await openDownload(tools.downloadUrl());
    return response === 1;
  }
  if (!check.missing.length) return true;
  const response = await ask({
    message: 'Install packages for local analysis?',
    detail: `Cairn will download ${check.missing.join(', ')} and their dependencies from CRAN and Bioconductor into your R user library. This may take several minutes.`,
    buttons: ['Install packages', 'Open without local analysis', 'Cancel'],
  });
  if (response !== 0) return response === 1;
  progress('Installing R packages. Keep Cairn open until setup finishes…');
  const result = await tools.installMissing(rscript, check.missing, { onProgress: progress });
  if (result.stillMissing.length) {
    throw new Error(`R could not load ${result.stillMissing.join(', ')}. Check your connection and R version, then choose “Use this computer” to retry.`);
  }
  return true;
}

module.exports = { prepareLocalR };
