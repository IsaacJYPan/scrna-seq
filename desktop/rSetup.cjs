'use strict';

// Checks that this computer's R can run these analyses, and installs the
// R packages it is missing. Everything here runs Rscript with a short script
// on stdin-free arguments; nothing is downloaded except by R's own installer
// from CRAN and Bioconductor.

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CRAN = 'https://cloud.r-project.org';
// Needed to start the analysis service and run the standard pipelines.
const CRAN_PACKAGES = ['plumber', 'jsonlite', 'digest', 'openssl', 'base64enc', 'Matrix', 'ggplot2', 'dplyr',
  'svglite', 'hdf5r', 'Seurat', 'harmony'];
const BIOC_PACKAGES = ['edgeR', 'limma'];
const REQUIRED_PACKAGES = [...CRAN_PACKAGES, ...BIOC_PACKAGES];
// Extra analyses: installed with the required packages, but R starts without
// them and the app shows those analyses as unavailable. CellChat and presto
// come from GitHub at the same commits as the server's R image (CellChat 2.1.2).
const EXTRA_ANALYSES = Object.freeze({
  enrichment: {
    label: 'Pathway enrichment',
    bioc: ['fgsea', 'clusterProfiler', 'AnnotationDbi', 'org.Hs.eg.db', 'org.Mm.eg.db', 'GO.db'],
  },
  cellchat: {
    label: 'Cell-cell communication (CellChat)',
    cran: ['remotes', 'NMF', 'ggalluvial', 'sna', 'ggpubr', 'ggnetwork', 'circlize', 'RSpectra', 'FNN', 'pbapply',
      'future.apply', 'shape', 'RcppArmadillo', 'reticulate', 'patchwork', 'cowplot'],
    bioc: ['ComplexHeatmap', 'BiocGenerics', 'BiocNeighbors'],
    github: [
      { name: 'presto', ref: 'immunogenomics/presto@a24772a135c7895a8183b007376050556c60a05b' },
      { name: 'CellChat', ref: 'jinworks/CellChat@a0d3b2d231d46c8787177fffeac908270c253747' },
    ],
  },
});
const EXTRA_PACKAGES = [...new Set(Object.values(EXTRA_ANALYSES).flatMap((group) =>
  [...(group.cran || []), ...(group.bioc || []), ...(group.github || []).map((g) => g.name)]))];
const GITHUB_PACKAGES = Object.values(EXTRA_ANALYSES).flatMap((group) => group.github || []);
const isCran = (name) => CRAN_PACKAGES.includes(name) || Object.values(EXTRA_ANALYSES).some((g) => (g.cran || []).includes(name));
const isBioc = (name) => BIOC_PACKAGES.includes(name) || Object.values(EXTRA_ANALYSES).some((g) => (g.bioc || []).includes(name));

// Which extra analyses cannot run, given the packages R cannot load.
function unavailableAnalyses(extraMissing) {
  return Object.entries(EXTRA_ANALYSES)
    .filter(([, group]) => [...(group.cran || []), ...(group.bioc || []), ...(group.github || []).map((g) => g.name)]
      .some((name) => extraMissing.includes(name)))
    .map(([key, group]) => ({ key, label: group.label }));
}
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
    `extra <- ${rVector(EXTRA_PACKAGES)}`,
    'extra_missing <- extra[!vapply(extra, requireNamespace, logical(1), quietly = TRUE)]',
    'extra_listed <- if (length(extra_missing)) paste0(\'"\', extra_missing, \'"\', collapse = ",") else ""',
    `cat(${rString(RESULT_PREFIX)}, '{"version":"', version, '","missing":[', listed, '],"extraMissing":[', extra_listed, ']}', "\\n", sep = "")`,
  ].join('\n');
}

// Installs whatever is missing into the user's own library, creating it when
// R's default user library does not exist yet (the usual case on Windows).
function installScript(missing) {
  const cran = missing.filter(isCran);
  const bioc = missing.filter(isBioc);
  const github = GITHUB_PACKAGES.filter((g) => missing.includes(g.name));
  return [
    'lib <- Sys.getenv("R_LIBS_USER")',
    'if (nzchar(lib)) { dir.create(lib, recursive = TRUE, showWarnings = FALSE); .libPaths(c(lib, .libPaths())) }',
    `options(repos = c(CRAN = ${rString(CRAN)}))`,
    // Prefer available binary packages on CRAN macOS builds, including
    // when a newer source release would require a compiler.
    'options(install.packages.compile.from.source = "never")',
    'type <- if (.Platform$OS.type == "windows") "binary" else getOption("pkgType")',
    cran.length ? `install.packages(${rVector(cran)}, lib = .libPaths()[1], type = type)` : '',
    // Bioconductor's annotation packages (org.Hs.eg.db, GO.db) have no Windows
    // binary; "both" installs them from source, which needs no compiler.
    bioc.length ? [
      'if (!requireNamespace("BiocManager", quietly = TRUE)) install.packages("BiocManager", lib = .libPaths()[1], type = type)',
      'bioc_type <- if (.Platform$OS.type == "windows") "both" else type',
      `BiocManager::install(${rVector(bioc)}, lib = .libPaths()[1], update = FALSE, ask = FALSE, type = bioc_type)`,
    ].join('\n') : '',
    // Pinned commits; compiling them needs build tools (Rtools on Windows,
    // the Xcode command-line tools on macOS).
    ...github.map((g) => `remotes::install_github(${rString(g.ref)}, lib = .libPaths()[1], upgrade = "never", dependencies = NA)`),
  ].filter(Boolean).join('\n');
}

// R code goes in a temporary file, not on the command line: Rscript.exe on
// Windows passes -e text on to R through a second command line, which breaks
// double quotes inside the code.
function writeRScript(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-r-'));
  const file = path.join(dir, 'script.R');
  fs.writeFileSync(file, code, { mode: 0o600 });
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function runR(rscript, code, { onLine, timeoutMs = 120000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const script = writeRScript(code);
    const child = spawn(rscript, ['--vanilla', script.file], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.on('close', script.cleanup);
    child.on('error', script.cleanup);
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

// Where R installs itself on each system. An app opened from Finder or the
// Start menu does not see the PATH of a terminal, so the usual install folders
// are checked by name too.
function rscriptCandidates({ env = process.env, platform = process.platform, exists = fs.existsSync,
  list = (dir) => fs.readdirSync(dir) } = {}) {
  const found = [];
  if (env.RSCRIPT_PATH) found.push(env.RSCRIPT_PATH);
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env.ProgramW6432, env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')]
      .filter(Boolean).map((root) => path.win32.join(root, 'R'));
    const versions = [];
    for (const root of [...new Set(roots)]) {
      let names = [];
      try { names = list(root); } catch { continue; }
      for (const name of names) {
        const match = /^R-(\d+\.\d+\.\d+)$/.exec(name);
        if (!match) continue;
        for (const sub of [['bin', 'x64'], ['bin']]) {
          const candidate = path.win32.join(root, name, ...sub, 'Rscript.exe');
          if (exists(candidate)) { versions.push({ version: match[1], path: candidate }); break; }
        }
      }
    }
    versions.sort((a, b) => compareVersions(b.version, a.version));
    found.push(...versions.map((v) => v.path), 'Rscript.exe');
  } else {
    if (platform === 'darwin') found.push('/Library/Frameworks/R.framework/Resources/bin/Rscript', '/opt/homebrew/bin/Rscript');
    found.push('/usr/local/bin/Rscript', '/usr/bin/Rscript', 'Rscript');
  }
  return [...new Set(found)];
}

// The first Rscript that runs, or null.
function findRscript(options = {}) {
  const run = options.run || ((file) => spawnSync(file, ['--version'], { windowsHide: true, timeout: 20000 }));
  for (const candidate of rscriptCandidates(options)) {
    if (path.isAbsolute(candidate) && !(options.exists || fs.existsSync)(candidate)) continue;
    const result = run(candidate);
    if (result && result.status === 0) return candidate;
  }
  return null;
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
    const list = (value) => (Array.isArray(value) ? value.map(String) : []);
    return { version: String(parsed.version), missing: list(parsed.missing), extraMissing: list(parsed.extraMissing) };
  } catch { return null; }
}

async function checkR(rscript, options = {}) {
  const { output } = await runR(rscript, checkScript(), options);
  const result = parseCheck(output);
  if (!result) throw Object.assign(new Error('R started but did not report its packages.'), { code: 'R_CHECK_FAILED' });
  return { ...result, unavailable: unavailableAnalyses(result.extraMissing), tooOld: compareVersions(result.version, MIN_R_VERSION) < 0 };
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
  const still = [...after.missing, ...after.extraMissing];
  return { installed: missing.filter((name) => !still.includes(name)), stillMissing: after.missing, extraMissing: after.extraMissing,
    unavailable: after.unavailable };
}

function downloadUrl(platform = process.platform) {
  if (platform === 'darwin') return CRAN + '/bin/macosx/';
  if (platform === 'win32') return CRAN + '/bin/windows/base/';
  return CRAN + '/bin/linux/';
}

module.exports = {
  downloadUrl,
  writeRScript,
  REQUIRED_PACKAGES, CRAN_PACKAGES, BIOC_PACKAGES, EXTRA_ANALYSES, EXTRA_PACKAGES, MIN_R_VERSION, unavailableAnalyses,
  checkScript, installScript, parseCheck, progressLine, checkR, installMissing, compareVersions,
  rscriptCandidates, findRscript,
};
