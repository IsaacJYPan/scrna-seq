'use strict';

// Checks that this computer's R can run these analyses, and installs the
// R packages it is missing. Everything here runs Rscript with a short script
// on stdin-free arguments; nothing is downloaded except by R's own installer
// from CRAN and Bioconductor.

const { spawn } = require('node:child_process');

const CRAN = 'https://cloud.r-project.org';
// Needed to start the analysis service and run the standard pipelines.
const CRAN_PACKAGES = ['plumber', 'jsonlite', 'digest', 'openssl', 'base64enc', 'Matrix', 'ggplot2', 'dplyr',
  'svglite', 'hdf5r', 'Seurat', 'harmony'];
const BIOC_PACKAGES = ['edgeR', 'limma'];
const REQUIRED_PACKAGES = [...CRAN_PACKAGES, ...BIOC_PACKAGES];
const MIN_R_VERSION = '4.3.0';
const RESULT_PREFIX = '@@cairn-r ';

function rString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
function rVector(values) {
  return `c(${values.map(rString).join(', ')})`;
}

// Prints R's version and the required packages it cannot load.
function checkScript() {
  return [
    `required <- ${rVector(REQUIRED_PACKAGES)}`,
    'missing <- required[!vapply(required, requireNamespace, logical(1), quietly = TRUE)]',
    'version <- paste(R.version$major, R.version$minor, sep = ".")',
    'listed <- if (length(missing)) paste0(\'"\', missing, \'"\', collapse = ",") else ""',
    `cat(${rString(RESULT_PREFIX)}, '{"version":"', version, '","missing":[', listed, ']}', "\\n", sep = "")`,
  ].join('\n');
}

// Installs whatever is missing into the user's own library, creating it when
// R's default user library does not exist yet (the usual case on Windows).
function installScript(missing) {
  const cran = missing.filter((name) => CRAN_PACKAGES.includes(name));
  const bioc = missing.filter((name) => BIOC_PACKAGES.includes(name));
  return [
    'lib <- Sys.getenv("R_LIBS_USER")',
    'if (nzchar(lib)) { dir.create(lib, recursive = TRUE, showWarnings = FALSE); .libPaths(c(lib, .libPaths())) }',
    `options(repos = c(CRAN = ${rString(CRAN)}))`,
    'type <- if (.Platform$OS.type == "windows") "binary" else getOption("pkgType")',
    cran.length ? `install.packages(${rVector(cran)}, lib = .libPaths()[1], type = type)` : '',
    bioc.length ? [
      'if (!requireNamespace("BiocManager", quietly = TRUE)) install.packages("BiocManager", lib = .libPaths()[1], type = type)',
      `BiocManager::install(${rVector(bioc)}, lib = .libPaths()[1], update = FALSE, ask = FALSE, type = type)`,
    ].join('\n') : '',
  ].filter(Boolean).join('\n');
}

function runR(rscript, code, { onLine, timeoutMs = 120000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(rscript, ['--vanilla', '-e', code], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let pending = '';
    const timer = setTimeout(() => { child.kill(); reject(Object.assign(new Error('R did not finish in time.'), { code: 'R_TIMEOUT' })); }, timeoutMs);
    const onData = (chunk) => {
      const text = chunk.toString();
      output = (output + text).slice(-200000);
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) onLine?.(line);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(Object.assign(new Error('R could not be started.'), { code: error.code === 'ENOENT' ? 'R_NOT_FOUND' : 'R_START_FAILED' }));
    });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}

function parseCheck(output) {
  const line = String(output).split(/\r?\n/).reverse().find((text) => text.startsWith(RESULT_PREFIX));
  if (!line) return null;
  try {
    const parsed = JSON.parse(line.slice(RESULT_PREFIX.length));
    return { version: String(parsed.version), missing: Array.isArray(parsed.missing) ? parsed.missing.map(String) : [] };
  } catch { return null; }
}

async function checkR(rscript, options = {}) {
  const { output } = await runR(rscript, checkScript(), options);
  const result = parseCheck(output);
  if (!result) throw Object.assign(new Error('R started but did not report its packages.'), { code: 'R_CHECK_FAILED' });
  return { ...result, tooOld: compareVersions(result.version, MIN_R_VERSION) < 0 };
}

// Install output is long; report one short line per package as it finishes.
function progressLine(line) {
  const done = /^\* DONE \(([^)]+)\)/.exec(line) || /^package '([^']+)' successfully unpacked/.exec(line);
  if (done) return `Installed ${done[1]}`;
  const start = /^trying URL '.*\/([A-Za-z0-9.]+)_[^/]*'/.exec(line);
  if (start) return `Downloading ${start[1]}`;
  return null;
}

async function installMissing(rscript, missing, { onProgress, env } = {}) {
  if (!missing.length) return { installed: [] };
  await runR(rscript, installScript(missing), {
    env, timeoutMs: 60 * 60 * 1000,
    onLine: (line) => { const text = progressLine(line); if (text) onProgress?.(text); },
  });
  const after = await checkR(rscript, { env });
  return { installed: missing.filter((name) => !after.missing.includes(name)), stillMissing: after.missing };
}

module.exports = {
  REQUIRED_PACKAGES, CRAN_PACKAGES, BIOC_PACKAGES, MIN_R_VERSION,
  checkScript, installScript, parseCheck, progressLine, checkR, installMissing, compareVersions,
};
