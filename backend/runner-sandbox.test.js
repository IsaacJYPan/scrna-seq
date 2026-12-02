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

  it('refuses free-form scripts, private inputs and an unreported runtime', async () => {
    const { run, store } = sandboxWith([]);
    await expect(run({ ...request, workflowOutputs: undefined })).rejects.toMatchObject({ code: 'EXPERT_R_UNAVAILABLE' });
    await expect(run({ ...request, privateInputs: [{ name: 'x' }] })).rejects.toMatchObject({ code: 'EXPERT_R_UNAVAILABLE' });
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

  it('explains a failed script and keeps its console output', async () => {
    steer('fail', 'Error in library(edgeR): there is no package called edgeR');
    const staged = stageCheckpoint('projects/proj_1/checkpoints/ck_c/object.rds');
    const error = await runner.runSandbox(home, payload({ ...staged, outputStorageKey: 'projects/proj_1/artifacts/art_4/result' })).catch((e) => e);
    expect(error).toMatchObject({ code: 'EXPERT_R_SCRIPT_FAILED', message: 'A package this method needs is not installed on this computer.' });
    expect(error.consoleTail).toContain('no package called edgeR');
    steer('fail', '');
  });
});

describe('ledger evidence from project history', () => {
  it('accepts run ids made by people (job_) as well as agent runs', () => {
    const id = `job_${'1'.repeat(24)}`;
    expect(normalizeEvidence([{ runId: id }])[0]).toMatchObject({ runId: id });
    expect(() => normalizeEvidence([{ runId: 'job_123' }])).toThrow(/run_… or job_…/);
  });
});
