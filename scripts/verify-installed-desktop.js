'use strict';

// Exercise the installed application in a fresh profile. Answer only the
// native R prompt. The --seurat check explicitly opts into package downloads.
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { execFileSync } = require('node:child_process');
const { findRscript, checkR } = require('../desktop/rSetup.cjs');
const realR = process.argv.includes('--seurat');

function runR(mode, profile, env) {
  const command = findRscript({ env });
  assert.ok(command, 'Rscript was not found');
  if (mode === 'before') {
    console.log('Discovered Rscript:', command);
    assert.ok(path.isAbsolute(command), 'R discovery unexpectedly depended on PATH');
  }
  const script = path.join(profile, 'desktop-seurat.R');
  fs.copyFileSync(path.join(__dirname, 'desktop-seurat.R'), script);
  execFileSync(command, ['--vanilla', script, mode, profile],
    { env, stdio: 'inherit', timeout: 120_000 });
}

async function verifyAnalysis(page, profile, env) {
  const check = await checkR(findRscript({ env }), { env });
  assert.deepEqual(check.missing, []);
  console.log('All required R packages load successfully.');
  runR('prepare', profile, env);
  const bytes = fs.readFileSync(path.join(profile, 'pbmc-small.h5')).toString('base64');
  const { project, id } = await page.evaluate(async encoded => {
    const api = window.electronAPI;
    const project = (await api.listProjects()).find(p => p.name === 'First project').id;
    const file = new File([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], 'pbmc-small.h5');
    const dataset = await api.uploadDataset(project, file, {}, 'tenx_h5');
    const input = await api.createProjectAnalysisObject(project, {
      datasetId: dataset.id, objectType: 'matrix', displayName: 'PBMC small',
      metadata: { source: 'dataset', fileType: 'tenx_h5' },
    });
    const job = await api.createProjectJob(project, {
      jobType: 'seurat.pipeline.v1', requestId: crypto.randomUUID(),
      datasetId: dataset.id, analysisObjectId: input.id,
      // This teaching dataset has only 230 genes and has already been filtered.
      parameters: { minCells: 0, minFeatures: 0, applyQcFilter: false, maxPercentMt: 100,
        variableFeatures: 150, pcaDims: 10, clusterDims: 8, umapDims: 8, umapNeighbors: 15, seed: 42 },
    });
    return { project, id: job.id };
  }, bytes);
  assert.ok(id, 'Missing pipeline job');
  for (let attempt = 0; attempt < 180; attempt++) {
    const job = await page.evaluate(([p, j]) => window.electronAPI.getProjectJob(p, j), [project, id]);
    if (job.status === 'completed') {
      assert.ok(job.resultAnalysisObjectId);
      runR('verify', profile, env);
      return;
    }
    if (['failed', 'canceled'].includes(job.status)) throw new Error(JSON.stringify(job.error));
    if (attempt % 10 === 0) console.log('Seurat job:', job.status);
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('Seurat pipeline timed out');
}

async function run() {
  const executablePath = process.env.CAIRN_TEST_EXECUTABLE;
  assert.ok(executablePath && fs.existsSync(executablePath), 'Missing installed app executable');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'Cairn profile '));
  const env = { ...process.env };
  if (realR) {
    delete env.RSCRIPT_PATH;
    delete env.R_LIBS;
    env.R_LIBS_USER = path.join(profile, 'R user library');
    env.R_LIBS_SITE = path.join(profile, 'empty site library');
    runR('before', profile, env);
  }
  const app = await electron.launch({ executablePath, env, args: ['--user-data-dir=' + profile], timeout: 60_000 });
  try {
    const setup = await app.firstWindow();
    await setup.locator('#use-built-in').waitFor();
    await app.evaluate(({ dialog }, install) => {
      dialog.showMessageBox = async (_window, options) => {
        const response = options.buttons.indexOf(install ? 'Install packages' : 'Open without local analysis');
        if (response === -1) throw new Error('Unexpected dialog during setup');
        return { response };
      };
    }, realR);
    const timeout = realR ? 3600000 : 150_000;
    const started = Date.now();
    const opened = Promise.race([
      app.waitForEvent('window', { timeout }),
      setup.locator('#built-in-error').waitFor({ state: 'visible', timeout })
        .then(async () => { throw new Error(await setup.locator('#built-in-error').innerText()); },
          () => new Promise(() => {})),
    ]);
    await setup.locator('#use-built-in').click();
    const page = await opened;
    if (realR) console.log('Local setup and first start:', Math.round((Date.now() - started) / 1000), 'seconds');
    await page.locator('#login-email').waitFor({ timeout: 45_000 });
    assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\//);
    await page.getByRole('button', { name: 'Sign up', exact: true }).click();
    await page.locator('#signup-name').fill('Desktop Test');
    if (realR) console.log('Local setup and first start:', Math.round((Date.now() - started) / 1000), 'seconds');
    await page.locator('#login-email').fill('desktop@example.org');
    await page.locator('#login-password').fill('Quiet-harbor-lantern-42');
    await page.locator('#signup-password-confirmation').fill('Quiet-harbor-lantern-42');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('button', { name: 'Create project', exact: true }).click();
    await page.getByLabel('Project name', { exact: true }).fill('First project');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('button', { name: 'Add dataset', exact: true }).first().waitFor({ timeout: 45_000 });
    console.log('Installed app opened a local project after first-run setup and sign-up.');
    if (realR) await verifyAnalysis(page, profile, env);
  } catch (error) {
    const logs = path.join(profile, 'built-in', 'logs');
    if (realR && fs.existsSync(logs)) {
      for (const file of ['web.log', 'worker.log', 'worker-compute.log']) {
        if (fs.existsSync(path.join(logs, file))) console.error(fs.readFileSync(path.join(logs, file), 'utf8')
          .split('\n').filter(line => /error|failed|warning|cannot|missing|script dir|plumber[.]R|no such file|execution halted/i.test(line)).slice(-15).join('\n'));
      }
    }
    for (const page of app.windows()) {
      console.error(await page.locator('body').innerText({ timeout: 2000 }).catch(() => 'Window closed'));
    }
    throw error;
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
