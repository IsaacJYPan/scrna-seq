'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '../..');
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map(k => [k, canonical(v[k])])
    );
  return v;
}
function runtimeIdentity(raw) {
  if (
    !raw ||
    raw.schema !== 'cairn.workflow-runtime.v1' ||
    !/^sha256:[a-f0-9]{64}$/.test(raw.imageDigest || '') ||
    !/^\d+\.\d+\.\d+$/.test(raw.rVersion || '') ||
    !Array.isArray(raw.packages) ||
    !raw.packages.length ||
    raw.packages.length > 1000
  )
    throw Object.assign(new Error('A pinned workflow runtime image and package inventory are required.'), {
      code: 'WORKFLOW_RUNTIME_REQUIRED'
    });
  const names = new Set();
  const packages = raw.packages
    .map(p => {
      if (
        !p ||
        !/^[A-Za-z][A-Za-z0-9.]{0,100}$/.test(p.name || '') ||
        names.has(p.name) ||
        typeof p.version !== 'string' ||
        !/^[0-9][A-Za-z0-9.+-]{0,80}$/.test(p.version)
      )
        throw new Error('Invalid workflow package inventory.');
      names.add(p.name);
      return { name: p.name, version: p.version };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return { schema: raw.schema, imageDigest: raw.imageDigest, rVersion: raw.rVersion, packages };
}
// Without CAIRN_WORKFLOW_RUNTIME_FILE, approved workflows use the R this server
// already runs its own analyses with, as that R describes itself. The web
// service records it and the worker reads the record, so nobody has to name an
// R version before agents can work. Every plan still pins the exact R version
// and packages, and the worker still checks them before a run. A new R or a
// changed package gives releases a new identity, as a new file would.
let defaultRuntime = null;
const runtimeFileIsSet = () => Boolean(process.env.CAIRN_WORKFLOW_RUNTIME_FILE);
async function loadDefaultRuntime(db) {
  if (runtimeFileIsSet() || typeof db.getWorkflowRuntimeDefault !== 'function') return;
  const saved = await db.getWorkflowRuntimeDefault();
  defaultRuntime = saved ? runtimeIdentity(saved) : null;
}
async function recordDefaultRuntime(db, readRuntime) {
  if (runtimeFileIsSet()) return null;
  const running = runtimeIdentity(await readRuntime());
  if (JSON.stringify(canonical(running)) !== JSON.stringify(canonical(defaultRuntime))) {
    await db.saveWorkflowRuntimeDefault(running);
    defaultRuntime = running;
  }
  return running;
}
// R takes a while to start, so keep asking until it answers once.
function watchDefaultRuntime(db, readRuntime, { retryMs = 10000, attempts = 60 } = {}) {
  let timer = null;
  let stopped = false;
  const attempt = async left => {
    try {
      await recordDefaultRuntime(db, readRuntime);
    } catch {
      if (stopped || left <= 1) return;
      timer = setTimeout(() => void attempt(left - 1), retryMs);
      timer.unref?.();
    }
  };
  if (!runtimeFileIsSet()) void attempt(attempts);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
function configuredRuntime(target = 'local') {
  const file = process.env.CAIRN_WORKFLOW_RUNTIME_FILE;
  if (!file) return target === 'local' ? defaultRuntime : null;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const profile = raw.targets ? raw.targets[target] : raw;
  return profile ? runtimeIdentity(profile) : null;
}
// The code that can change what an approved run computes: everything the job
// worker loads (followed through require() from worker.js, so a new helper
// cannot escape by being left off a list), all R, the shared contracts, the
// trusted methods, the in-process worker wiring in server.js, and the package
// and image definitions. HTTP routes, the agent CLI and admin screens are not
// part of it: editing them no longer makes every approved study stale.
// Tests and data are excluded.
const WORKER_ROOTS = ['worker.js', 'backend/jobWorker.js', 'backend/workerRuntime.js'];
const LOCAL_REQUIRE = /require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;
function resolveLocal(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // try the next form
    }
  }
  throw new Error(`Workflow source cannot resolve ${spec} from ${path.relative(ROOT, fromFile)}.`);
}
function workerClosure() {
  const seen = new Set();
  const visit = file => {
    if (seen.has(file)) return;
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('Workflow source cannot contain symlinks.');
    seen.add(file);
    if (!file.endsWith('.js')) return;
    for (const match of fs.readFileSync(file, 'utf8').matchAll(LOCAL_REQUIRE)) visit(resolveLocal(file, match[2]));
  };
  for (const root of WORKER_ROOTS) visit(path.join(ROOT, root));
  return [...seen].map(file => path.relative(ROOT, file).split(path.sep).join('/'));
}
function sourceManifest() {
  const files = [
    'server.js',
    'package.json',
    'package-lock.json',
    'Dockerfile',
    'r-backend/Dockerfile',
    'trusted-methods/catalog.json',
    'trusted-methods/workflows.json',
    ...workerClosure()
  ];
  function walk(dir, pattern) {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const name = dir + '/' + e.name;
      if (e.isSymbolicLink()) throw new Error('Workflow source cannot contain symlinks.');
      if (e.isDirectory()) {
        if (!['tests', 'node_modules'].includes(e.name)) walk(name, pattern);
      } else if (pattern.test(e.name) && !e.name.includes('.test.') && !e.name.startsWith('_'))
        files.push(name);
    }
  }
  walk('r-backend', /\.R$/);
  // Loaded by the worker through import(), which the require() walk does not follow.
  walk('shared', /\.(js|mjs|cjs|json)$/);
  walk('trusted-methods/methods', /\.(js|mjs|cjs|R)$/);
  return [...new Set(files)].sort().map(file => ({
    path: file,
    sha256: crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(ROOT, file)))
      .digest('hex')
  }));
}
// The web image leaves out r-backend and other worker-only sources, so the
// snapshot can fail there. Requiring this module must still work (the server
// records its default R runtime through it); only checking trust needs it.
let startupSource;
let startupSourceError = null;
try {
  startupSource = sourceManifest();
} catch (error) {
  startupSourceError = error;
}
function trustManifest() {
  if (startupSourceError) throw startupSourceError;
  const source = sourceManifest();
  if (JSON.stringify(source) !== JSON.stringify(startupSource))
    throw Object.assign(
      new Error('Workflow source changed after server startup; restart before approving or executing releases.'),
      { code: 'WORKFLOW_SOURCE_CHANGED' }
    );
  return {
    schema: 'cairn.workflow-trust.v2',
    source,
    runtime: configuredRuntime(),
    slurmRuntime: process.env.CAIRN_WORKFLOW_RUNTIME_FILE ? configuredRuntime('slurm') : null
  };
}
function assertRuntime(expected, actual) {
  if (
    !expected ||
    JSON.stringify(canonical(runtimeIdentity(expected))) !== JSON.stringify(canonical(runtimeIdentity(actual)))
  )
    throw Object.assign(new Error('Workflow runtime differs from the approved image/package inventory.'), {
      code: 'WORKFLOW_RUNTIME_MISMATCH'
    });
}
function trustError(code, message) {
  return Object.assign(new Error(message), { code });
}

// Whether an agent run owns the job. The claim records it on the job; when a
// job arrives without that fact the database is asked, and if neither can
// answer the check fails closed rather than assuming a human job.
async function isAgentJob(db, job) {
  if (typeof job.agentRun === 'boolean') return job.agentRun;
  if (typeof db.query !== 'function') {
    throw trustError('WORKFLOW_TRUST_UNAVAILABLE', 'Cannot determine whether this job belongs to an agent run.');
  }
  const { rows } = await db.query('SELECT 1 FROM agent_runs WHERE job_id = $1', [job.id]);
  return rows.length > 0;
}

async function verifyJobTrust(db, job, callR, slurm) {
  // Human jobs carry no approved plan. Agent jobs always must, and a missing
  // accessor or trust record is an error, never a reason to skip the check.
  if (!(await isAgentJob(db, job))) return;
  if (typeof db.getAgentRunTrustForJob !== 'function') {
    throw trustError('WORKFLOW_TRUST_UNAVAILABLE', 'The approved plan of this agent run cannot be read.');
  }
  const plan = await db.getAgentRunTrustForJob(job.id);
  if (!plan) throw trustError('WORKFLOW_TRUST_MISSING', 'This agent run has no approved plan.');
  await loadDefaultRuntime(db);
  const release = require('./catalog')
    .currentReleases()
    .find(r => r.id === plan.release.id);
  if (!release || release.digest !== plan.release.digest)
    throw Object.assign(new Error('Approved workflow source changed before execution.'), {
      code: 'WORKFLOW_SOURCE_CHANGED'
    });
  const runnerPinned = plan.trust?.runtimeSource?.kind === 'runner';
  if (runnerPinned) {
    // The plan pinned the runtime its owner's computer reported; the job must
    // run on that same computer, which is attested again below.
    if (!job.runnerId || job.runnerId !== plan.trust.runtimeSource.runnerId)
      throw Object.assign(new Error('This run was planned for a different computer.'), { code: 'WORKFLOW_RUNTIME_MISMATCH' });
  } else {
    assertRuntime(plan.trust?.runtime, configuredRuntime(job.executionTarget || 'local'));
  }
  if (plan.design) await require('./design').verifyDesign(db, plan);
  for (const input of plan.inputs?.samples || []) {
    const { rows } = await db.query('SELECT sha256 FROM datasets WHERE id=$1 AND project_id=$2', [
      input.datasetId,
      plan.projectId
    ]);
    if (rows[0]?.sha256 !== input.datasetSha256)
      throw Object.assign(new Error('A pinned multi-sample input changed before execution.'), {
        code: 'WORKFLOW_INPUT_CHANGED'
      });
  }
  if (job.executionTarget === 'slurm') {
    if (!slurm?.attestRuntime)
      throw Object.assign(new Error('Slurm runtime attestation is unavailable.'), {
        code: 'WORKFLOW_TARGET_UNQUALIFIED'
      });
    assertRuntime(plan.trust.runtime, await slurm.attestRuntime());
    job.workflowTrust = plan.trust;
    return;
  }
  const response = await callR({ method: 'GET', path: '/runtime/workflow-trust', timeoutMs: 30000 });
  if (response.status !== 200)
    throw Object.assign(new Error('Workflow runtime attestation unavailable.'), {
      code: 'WORKFLOW_RUNTIME_UNAVAILABLE'
    });
  assertRuntime(plan.trust.runtime, response.body);
  assertServiceSource(plan.trust.source, response.body);
}
// The R files the R service actually loads must match the approved source.
// Root build/demo/HPC scripts are pinned by the release but are not shipped
// in the service image. HPC verifies its staged runner independently.
const SERVICE_ROOTS = new Set(['plumber.R', 'run.R', 'expert-runner.R', 'private-kernel-init.R', 'generate-demo-template.R']);
function assertServiceSource(approvedSource, attested) {
  const expected = (approvedSource || []).filter(
    f =>
      (f.path.startsWith('r-backend/lib/') && f.path.endsWith('.R')) ||
      SERVICE_ROOTS.has(f.path.replace(/^r-backend\//, ''))
  );
  const actual = new Map(((attested && attested.source) || []).map(f => [f.path, f.sha256]));
  if (expected.some(f => actual.get(f.path) !== f.sha256))
    throw Object.assign(new Error('R service code differs from the approved source manifest.'), {
      code: 'WORKFLOW_SOURCE_CHANGED'
    });
}
// The runtime a connected computer reports, checked as a plan pin: a valid
// identity, and the approved R analysis code. A computer running an older or
// edited copy of the analysis code is refused before anything is planned.
function runnerRuntimePin(release, attestation) {
  let runtime;
  try {
    runtime = runtimeIdentity(attestation.manifest);
  } catch {
    throw Object.assign(new Error('The connected computer reported an R installation that cannot be pinned. Ask its owner to update the runner.'), {
      code: 'WORKFLOW_RUNTIME_REQUIRED'
    });
  }
  try {
    assertServiceSource(release.definition.trust.source, attestation.manifest);
  } catch {
    throw Object.assign(new Error('The connected computer runs a different version of the analysis code than this server approved. Ask its owner to update the runner.'), {
      code: 'WORKFLOW_SOURCE_CHANGED'
    });
  }
  return { runtime, runtimeSource: { kind: 'runner', runnerId: attestation.runnerId } };
}
// Whether the running R matches the pinned runtime, for the person approving
// releases. Approvals are made against the pin; if R has changed since (a
// package installed or upgraded), every approved run would be refused, so say
// so before anyone approves or plans.
async function runtimeDriftStatus(readRuntime, { pinned = configuredRuntime } = {}) {
  let expected;
  try {
    const raw = pinned();
    expected = raw ? runtimeIdentity(raw) : null;
  } catch {
    return { status: 'invalid_pin' };
  }
  if (!expected) return { status: 'unpinned' };
  let actual;
  try {
    actual = runtimeIdentity(await readRuntime());
  } catch {
    return { status: 'unavailable' };
  }
  if (JSON.stringify(canonical(expected)) === JSON.stringify(canonical(actual))) return { status: 'match' };
  const before = new Map(expected.packages.map(p => [p.name, p.version]));
  const after = new Map(actual.packages.map(p => [p.name, p.version]));
  const added = actual.packages.filter(p => !before.has(p.name)).map(p => `${p.name} ${p.version}`);
  const removed = expected.packages.filter(p => !after.has(p.name)).map(p => `${p.name} ${p.version}`);
  const changed = actual.packages
    .filter(p => before.has(p.name) && before.get(p.name) !== p.version)
    .map(p => `${p.name} ${before.get(p.name)} → ${p.version}`);
  return {
    status: 'differs',
    rVersion: expected.rVersion === actual.rVersion ? null : { pinned: expected.rVersion, running: actual.rVersion },
    added: added.slice(0, 20),
    removed: removed.slice(0, 20),
    changed: changed.slice(0, 20),
  };
}

module.exports = {
  trustManifest, configuredRuntime, runtimeIdentity, assertRuntime, assertServiceSource,
  runnerRuntimePin, verifyJobTrust, isAgentJob, runtimeDriftStatus,
  loadDefaultRuntime, recordDefaultRuntime, watchDefaultRuntime,
};
