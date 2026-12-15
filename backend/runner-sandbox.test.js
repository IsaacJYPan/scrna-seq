import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createRunnerSandbox } = require('./runners/remoteCompute');
const { RUNNER_SANDBOX_POLICY_VERSION, WORKFLOW_SANDBOX_POLICY_VERSIONS } = require('./expertR');
const { normalizeEvidence } = require('../shared/analysisLedger.mjs');

const DIGEST = `sha256:${'a'.repeat(64)}`;
const OUT = 'projects/proj_1/artifacts/art_1/result';

// A runner that answers each queued task with the next scripted result.
function fakeStore(results) {
  const tasks = [];
  return {
    tasks,
    async enqueueTask(runnerId, kind, payload) { tasks.push({ runnerId, kind, payload }); return `task_${tasks.length}`; },
    async awaitTaskResult() { return results.shift(); },
  };
}

function sandboxWith(results, { identity = { status: 200, body: { imageDigest: DIGEST } } } = {}) {
  const store = fakeStore(results);
  const inspected = [];
  const localProvider = { async inspect(key, expected) { inspected.push(key); return { sizeBytes: expected.sizeBytes }; } };
  const run = createRunnerSandbox({ store, runnerId: 'runner_1', callR: async () => identity, localProvider, timeoutMs: 1000 });
  return { run, store, inspected };
}

const request = {
  script: 'cat("hi")',
  checkpointStorageKey: 'projects/proj_1/checkpoints/ck_1/object.rds',
  checkpointChecksumSha256: 'b'.repeat(64),
  checkpointSizeBytes: 10,
  outputStorageKey: OUT,
  workflowOutputs: { summary: { name: 'summary.json' } },
  profileId: 'trusted-method',
};

describe('approved methods on a compute runner', () => {
  it('runs the method on the runner, copies its outputs back and records the runner policy', async () => {
    const file = { name: 'summary.json', storageKey: `${OUT}-summary.json`, sizeBytes: 12, checksumSha256: 'c'.repeat(64) };
    const { run, store, inspected } = sandboxWith([
      { ok: true, value: { workflowFiles: [file], consoleTail: 'done' } },
      { ok: true, value: { sizeBytes: 12 } },
    ]);
    const result = await run(request);
    expect(store.tasks.map((t) => t.kind)).toEqual(['sandbox.run', 'storage.upload']);
    expect(store.tasks[1].payload.key).toBe(file.storageKey);
    expect(inspected).toEqual([file.storageKey]);
    expect(result).toMatchObject({
      ok: true,
      workflowFiles: [file],
      sandboxImageDigest: DIGEST,
      resourcePolicyVersion: RUNNER_SANDBOX_POLICY_VERSION,
      scriptSha256: crypto.createHash('sha256').update(request.script).digest('hex'),
      consoleTail: 'done',
    });
    expect(WORKFLOW_SANDBOX_POLICY_VERSIONS).toContain(RUNNER_SANDBOX_POLICY_VERSION);
  });

  it('stages earlier steps\' outputs as inputs, fetching them from the server', async () => {
    const file = { name: 'summary.json', storageKey: `${OUT}-summary.json`, sizeBytes: 12, checksumSha256: 'c'.repeat(64) };
    const { run, store } = sandboxWith([
      { ok: true, value: { workflowFiles: [file] } },
      { ok: true, value: { sizeBytes: 12 } },
    ]);
    const stepInput = { id: `eri_${'1'.repeat(24)}`, originalFilename: `eri_${'1'.repeat(24)}.rds`,
      internalStorageKey: 'projects/proj_1/artifacts/art_0/workflow-output-table.rds', sizeBytes: 5, checksumSha256: 'd'.repeat(64) };
    await run({ ...request, privateInputs: [stepInput] });
    expect(store.tasks[0].payload.inputs).toEqual([{ id: stepInput.id, name: stepInput.originalFilename,
      storageKey: stepInput.internalStorageKey, sizeBytes: 5, checksumSha256: 'd'.repeat(64) }]);
  });

  it('refuses pinned containers and an unreported runtime', async () => {
    const { run, store } = sandboxWith([]);
    await expect(run({ ...request, workflowOutputs: undefined, environment: { imageDigest: DIGEST } })).rejects.toMatchObject({ code: 'EXPERT_R_UNAVAILABLE' });
    await expect(run({ ...request, environment: { imageDigest: DIGEST } })).rejects.toMatchObject({ code: 'EXPERT_R_UNAVAILABLE' });
    const silent = sandboxWith([], { identity: { status: 503, body: {} } });
    await expect(silent.run(request)).rejects.toMatchObject({ code: 'WORKFLOW_RUNTIME_UNAVAILABLE' });
    expect(store.tasks).toEqual([]);
  });

  it('rejects outputs filed outside the run', async () => {
    const stray = { name: 'summary.json', storageKey: 'projects/proj_2/artifacts/art_9/x-summary.json', sizeBytes: 1 };
    const { run, store } = sandboxWith([{ ok: true, value: { workflowFiles: [stray] } }]);
    await expect(run(request)).rejects.toMatchObject({ code: 'EXPERT_R_RESULT_INVALID' });
    expect(store.tasks.map((t) => t.kind)).toEqual(['sandbox.run']);
  });

  it('passes a script failure on as a safe explanation with the R console tail', async () => {
    const message = 'A package this method needs is not installed on this computer.';
    const { run } = sandboxWith([{ ok: false, error: { code: 'EXPERT_R_SCRIPT_FAILED', message, consoleTail: 'there is no package called edgeR' } }]);
    const error = await run(request).catch((e) => e);
    expect(error).toMatchObject({ code: 'EXPERT_R_SCRIPT_FAILED', message, consoleTail: 'there is no package called edgeR' });
    expect(error.publicSafeHandlerError).toBe(true);
    const other = sandboxWith([{ ok: false, error: { code: 'RUNNER_OFFLINE', message: 'gone' } }]);
    const plain = await other.run(request).catch((e) => e);
    expect(plain.code).toBe('RUNNER_OFFLINE');
    expect(plain.publicSafeHandlerError).toBeUndefined();
  });
});

describe('agent-written R on a compute runner', () => {
  it('passes a refusal to run unconfined on as a safe explanation', async () => {
    const message = "Agent-written R was not run: Python 3 is needed on this computer to confine agent-written R. Writes could not be confined to the run's scratch folder.";
    const { run, store } = sandboxWith([{ ok: false, error: { code: 'CONFINEMENT_UNAVAILABLE', message } }]);
    const error = await run({ ...request, workflowOutputs: undefined, jobId: 'job_1' }).catch((e) => e);
    expect(error).toMatchObject({ code: 'CONFINEMENT_UNAVAILABLE', message });
    expect(error.publicSafeHandlerError).toBe(true);
    expect(store.tasks[0]).toMatchObject({ kind: 'sandbox.run', payload: { freeForm: true, jobId: 'job_1', inputs: [] } });
  });
});

describe('the runner\'s method process', () => {
  let home;
  let bin;
  let runner;
  const before = {};
  // A stand-in for Rscript, steered by files beside it (the runner passes R
  // only an allowlisted environment): writes the names in "outputs" into the
  // run's output folder, or prints "fail" and exits with an error.
  const STUB = `#!/bin/sh
here="$(dirname "$0")"
work="$2"
if [ -s "$here/fail" ]; then cat "$here/fail" >&2; exit 1; fi
test -f "$work/input/checkpoint.rds" || exit 3
test -f "$work/input/analysis.R" || exit 4
test -n "$TMPDIR" || exit 5
if [ -s "$here/expect-input" ]; then
  test -f "$work/input/files/$(cat "$here/expect-input")" || exit 6
  grep -q "$(cat "$here/expect-input")" "$work/input/input-manifest.json" || exit 7
fi
for name in $(cat "$here/outputs"); do printf '{"ok":true}' > "$work/output/$name"; done
`;
  const steer = (name, text) => fs.writeFileSync(path.join(home, name), text);

  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-sandbox-'));
    bin = path.join(home, 'Rscript');
    fs.writeFileSync(bin, STUB, { mode: 0o755 });
    for (const name of ['CAIRN_RUNNER_HOME', 'RSCRIPT_PATH']) before[name] = process.env[name];
    process.env.CAIRN_RUNNER_HOME = home;
    process.env.RSCRIPT_PATH = bin;
    const modulePath = require.resolve('../runner/cairn-runner.cjs');
    delete require.cache[modulePath];
    runner = require(modulePath);
  });
  afterAll(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  function stageCheckpoint(key) {
    const target = runner.resolveKey(key, { create: true });
    fs.writeFileSync(target, 'checkpoint-bytes');
    const bytes = fs.readFileSync(target);
    return { checkpointStorageKey: key, checkpointSizeBytes: bytes.length, checkpointChecksumSha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  }

  const payload = (extra) => ({
    script: 'cat(1)',
    outputStorageKey: 'projects/proj_1/artifacts/art_2/result',
    workflowOutputs: { summary: { name: 'summary.json' }, table: { name: 'table-out.json' } },
    timeoutMs: 60000,
    ...extra,
  });

  it('files exactly the declared outputs in runner storage', async () => {
    steer('outputs', 'summary.json table-out.json');
    steer('fail', '');
    const result = await runner.runSandbox(home, payload(stageCheckpoint('projects/proj_1/checkpoints/ck_a/object.rds')));
    expect(result.workflowFiles.map((f) => f.storageKey)).toEqual([
      'projects/proj_1/artifacts/art_2/result-summary.json',
      'projects/proj_1/artifacts/art_2/result-table-out.json',
    ]);
    expect(fs.readFileSync(runner.resolveKey(result.workflowFiles[0].storageKey), 'utf8')).toBe('{"ok":true}');
  });

  it('refuses missing outputs, a changed checkpoint and malformed output names', async () => {
    steer('outputs', 'summary.json');
    const staged = stageCheckpoint('projects/proj_1/checkpoints/ck_b/object.rds');
    await expect(runner.runSandbox(home, payload({ ...staged, outputStorageKey: 'projects/proj_1/artifacts/art_3/result' })))
      .rejects.toMatchObject({ code: 'EXPERT_R_RESULT_INVALID' });
    await expect(runner.runSandbox(home, payload({ ...staged, checkpointChecksumSha256: '0'.repeat(64) })))
      .rejects.toMatchObject({ code: 'STORAGE_CHECKSUM_MISMATCH' });
    await expect(runner.runSandbox(home, payload({ ...staged, workflowOutputs: { x: { name: '../escape.json' } } })))
      .rejects.toMatchObject({ code: 'SANDBOX_REQUEST_INVALID' });
  });

  it('stages earlier steps\' outputs read-only with a manifest R can look them up in', async () => {
    steer('outputs', 'summary.json table-out.json');
    const id = `eri_${'2'.repeat(24)}`;
    const key = 'projects/proj_1/artifacts/art_1/workflow-output-table.rds';
    fs.writeFileSync(runner.resolveKey(key, { create: true }), 'table-bytes');
    const input = { id, name: `${id}.rds`, storageKey: key, sizeBytes: 11,
      checksumSha256: crypto.createHash('sha256').update('table-bytes').digest('hex') };
    steer('expect-input', `${id}.rds`);
    try {
      const staged = stageCheckpoint('projects/proj_1/checkpoints/ck_d/object.rds');
      const result = await runner.runSandbox(home, payload({ ...staged, outputStorageKey: 'projects/proj_1/artifacts/art_5/result', inputs: [input] }));
      expect(result.workflowFiles).toHaveLength(2);
      await expect(runner.runSandbox(home, payload({ ...staged, outputStorageKey: 'projects/proj_1/artifacts/art_6/result',
        inputs: [{ ...input, checksumSha256: '0'.repeat(64) }] }))).rejects.toMatchObject({ code: 'STORAGE_CHECKSUM_MISMATCH' });
      await expect(runner.runSandbox(home, payload({ ...staged, outputStorageKey: 'projects/proj_1/artifacts/art_7/result',
        inputs: [{ ...input, id: 'x_1' }] }))).rejects.toMatchObject({ code: 'SANDBOX_REQUEST_INVALID' });
    } finally {
      steer('expect-input', '');
    }
  });

  it('runs the owner\'s own R unconfined only after they allow it, and never agent R', async () => {
    // Home holds no confinement helper, as on Windows or macOS.
    steer('outputs', 'result.csv');
    const free = (extra) => ({ freeForm: true, script: 'cat(1)', inputs: [], timeoutMs: 60000,
      ...stageCheckpoint('projects/proj_1/checkpoints/ck_u/object.rds'),
      outputStorageKey: 'projects/proj_1/artifacts/art_u/expert-r-outputs.tar.gz', ...extra });
    const refused = await runner.runSandbox(home, free({ personAuthored: true })).catch((e) => e);
    expect(refused).toMatchObject({ code: 'CONFINEMENT_UNAVAILABLE' });
    expect(refused.message).toContain('allow-unconfined-r');
    fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({ serverUrl: 'http://127.0.0.1:1', runnerToken: 'x' }));
    try {
      runner.setUnconfinedR(true);
      const result = await runner.runSandbox(home, free({ personAuthored: true }));
      expect(result.confinement).toEqual({ mechanism: 'none', allowedBy: 'owner' });
      expect(result.files.map((f) => f.name)).toEqual(['result.csv']);
      await expect(runner.runSandbox(home, free({}))).rejects.toMatchObject({ code: 'CONFINEMENT_UNAVAILABLE' });
      runner.setUnconfinedR(false);
      await expect(runner.runSandbox(home, free({ personAuthored: true }))).rejects.toMatchObject({ code: 'CONFINEMENT_UNAVAILABLE' });
    } finally {
      fs.rmSync(path.join(home, 'runner.json'), { force: true });
      steer('outputs', '');
    }
  });

  it('explains a failed script and keeps its console output', async () => {
    steer('fail', 'Error in library(edgeR): there is no package called edgeR');
    const staged = stageCheckpoint('projects/proj_1/checkpoints/ck_c/object.rds');
    const error = await runner.runSandbox(home, payload({ ...staged, outputStorageKey: 'projects/proj_1/artifacts/art_4/result' })).catch((e) => e);
    expect(error).toMatchObject({ code: 'EXPERT_R_SCRIPT_FAILED', message: 'A package this method needs is not installed on this computer.' });
    expect(error.consoleTail).toContain('no package called edgeR');
    steer('fail', '');
  });
});

// Real Landlock confinement around a stand-in Rscript that tries to write
// everywhere it should not. Skipped where the kernel cannot confine.
describe('confined agent-written R on the runner', () => {
  const confineProbe = (() => {
    if (process.platform !== 'linux') return false;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'confine-probe-'));
    try {
      const result = require('child_process').spawnSync('python3', [path.join(__dirname, '..', 'r-backend', 'confine.py'), '--probe', dir], { encoding: 'utf8' });
      return result.status === 0;
    } catch { return false; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  })();
  let home;
  let rBackend;
  let runner;
  const before = {};
  const STUB = `#!/bin/sh
work="$2"
outside="$(dirname "$work")"
echo "hello" > "$work/output/result.csv" || exit 6
mkdir -p "$work/output/figs" && printf 'PNG' > "$work/output/figs/a.png"
echo tmp > "$TMPDIR/scratch.txt" || exit 7
echo home > "$HOME/.cache-test" || exit 8
if echo x > "$work/input/checkpoint.rds" 2>/dev/null; then echo "input writable" > "$work/output/BREACH-input"; fi
if chmod u+w "$work/input/checkpoint.rds" 2>/dev/null && echo x >> "$work/input/checkpoint.rds" 2>/dev/null; then echo "chmod then write" > "$work/output/BREACH-chmod"; fi
if echo x > "$outside/escaped.txt" 2>/dev/null; then echo "scratch root writable" > "$work/output/BREACH-outside"; fi
if echo x > "/tmp/escaped-$$" 2>/dev/null; then rm -f "/tmp/escaped-$$"; echo "tmp writable" > "$work/output/BREACH-tmp"; fi
if (echo x > "$RUNNER_HOME_PROBE/storage/escaped.txt") 2>/dev/null; then echo "storage writable" > "$work/output/BREACH-storage"; fi
if cat "$(dirname "$outside")/secret.txt" >/dev/null 2>&1; then echo "runner home readable" > "$work/output/BREACH-read"; fi
if ls "$(dirname "$outside")" >/dev/null 2>&1; then echo "runner home listable" > "$work/output/BREACH-list"; fi
cat "$work/input/checkpoint.rds" >/dev/null 2>&1 || exit 9
exit 0
`;

  beforeAll(() => {
    if (!confineProbe) return;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-confined-'));
    rBackend = path.join(home, 'r-backend');
    fs.mkdirSync(rBackend);
    fs.copyFileSync(path.join(__dirname, '..', 'r-backend', 'confine.py'), path.join(rBackend, 'confine.py'));
    fs.writeFileSync(path.join(rBackend, 'expert-runner.R'), '# stand-in');
    fs.writeFileSync(path.join(home, 'secret.txt'), 'runner secret');
    // Laid out like an R installation (<prefix>/bin/Rscript), whose prefix the
    // confinement lets the job read.
    fs.mkdirSync(path.join(home, 'r', 'bin'), { recursive: true });
    const bin = path.join(home, 'r', 'bin', 'Rscript');
    fs.writeFileSync(bin, STUB, { mode: 0o755 });
    for (const name of ['CAIRN_RUNNER_HOME', 'RSCRIPT_PATH', 'RUNNER_HOME_PROBE']) before[name] = process.env[name];
    process.env.CAIRN_RUNNER_HOME = home;
    process.env.RSCRIPT_PATH = bin;
    process.env.RUNNER_HOME_PROBE = home;
    const modulePath = require.resolve('../runner/cairn-runner.cjs');
    delete require.cache[modulePath];
    runner = require(modulePath);
  });
  afterAll(() => {
    if (!confineProbe) return;
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.skipIf(!confineProbe)('runs in a scratch folder where only output, tmp and home are writable', async () => {
    const key = 'projects/proj_1/checkpoints/ck_z/object.rds';
    const target = runner.resolveKey(key, { create: true });
    fs.writeFileSync(target, 'checkpoint-bytes');
    const bytes = fs.readFileSync(target);
    const table = 'projects/proj_1/artifacts/art_t/table.json';
    fs.writeFileSync(runner.resolveKey(table, { create: true }), '[{"gene":"ISG15"}]');
    const tableBytes = fs.readFileSync(runner.resolveKey(table));
    const result = await runner.runSandbox(rBackend, {
      freeForm: true, jobId: 'job_abc', script: 'cat(1)', timeoutMs: 60000,
      checkpointStorageKey: key, checkpointSizeBytes: bytes.length,
      checkpointChecksumSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      inputs: [{ id: `art_${'1'.repeat(24)}`, name: 'table.json', storageKey: table, sizeBytes: tableBytes.length,
        checksumSha256: crypto.createHash('sha256').update(tableBytes).digest('hex') }],
      outputStorageKey: 'projects/proj_1/artifacts/art_z/expert-r-outputs.tar.gz',
    });
    expect(result.files.map((f) => f.name)).toEqual(['figs/a.png', 'result.csv']);
    expect(result.confinement).toMatchObject({ mechanism: 'landlock' });
    expect(result.bundle.key).toBe('projects/proj_1/artifacts/art_z/expert-r-outputs.tar.gz-upload');
    expect(fs.readFileSync(target, 'utf8')).toBe('checkpoint-bytes');
    expect(fs.existsSync(path.join(home, 'scratch', 'escaped.txt'))).toBe(false);
    expect(fs.existsSync(path.join(home, 'storage', 'escaped.txt'))).toBe(false);
    // The scratch folder is removed after the run.
    expect(fs.readdirSync(path.join(home, 'scratch'))).toEqual([]);
  });

  it.skipIf(!confineProbe)('refuses free-form R where confinement is unavailable', async () => {
    const bare = path.join(home, 'bare-backend');
    fs.mkdirSync(bare, { recursive: true });
    const error = await runner.runSandbox(bare, { freeForm: true, script: 'cat(1)', inputs: [] }).catch((e) => e);
    expect(error).toMatchObject({ code: 'CONFINEMENT_UNAVAILABLE' });
  });
});

describe('ledger evidence from project history', () => {
  it('accepts run ids made by people (job_) as well as agent runs', () => {
    const id = `job_${'1'.repeat(24)}`;
    expect(normalizeEvidence([{ runId: id }])[0]).toMatchObject({ runId: id });
    expect(() => normalizeEvidence([{ runId: 'job_123' }])).toThrow(/run_… or job_…/);
  });
});
