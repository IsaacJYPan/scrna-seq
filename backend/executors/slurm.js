'use strict';

// Slurm execution target (docs/spec.md phases 3-4). Runs the Seurat pipeline,
// and agent sandbox runs on a qualified cluster, through a login node over SSH
// with a fixed command set (mkdir, chmod, sbatch, sacct, squeue, scancel, sinfo,
// tail, tar, rm, and for sandbox remote folders realpath, stat, find, dd, cp,
// sha256sum) plus scp. Commands are built from validated tokens only; no
// caller-supplied text reaches the remote shell.
//
// Each job gets <SLURM_REMOTE_ROOT>/<jobId>/ with the exact runner code, its
// parameters, staged inputs, and an output directory. The dispatch record
// (hpc_dispatches) is written before sbatch so a restarted worker re-attaches to
// the submitted Slurm job instead of submitting a second one.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { codedError } = require('../codedError');
const { localTarCommand } = require('../localTar');

const ROOT = path.join(__dirname, '..', '..');
const RUNNER_FILES = [
  { local: 'r-backend/hpc-runner.R', remote: 'hpc-runner.R' },
  { local: 'r-backend/lib/seuratPipelineCore.R', remote: 'lib/seuratPipelineCore.R' },
];
// Checkpoint-backed table analyses: one runner script, its analysis library,
// the table it writes, and the error code a checksum mismatch reports.
const TABLE_ANALYSES = {
  markers: {
    runner: 'hpc-markers.R', lib: 'clusterMarkers.R', table: 'markers.csv',
    errorCode: 'DEG_RESULT_WRITE_FAILED', label: 'cluster marker table',
  },
  enrichment: {
    runner: 'hpc-enrichment.R', lib: 'enrichmentGsea.R', table: 'enrichment.csv',
    errorCode: 'ENRICHMENT_RESULT_WRITE_FAILED', label: 'pathway-enrichment table',
  },
  condition: {
    runner: 'hpc-condition.R', lib: 'conditionComparison.R', table: 'condition.csv',
    errorCode: 'CONDITION_COMPARISON_WRITE_FAILED', label: 'condition comparison table',
  },
  cellchat: {
    runner: 'hpc-cellchat.R', lib: 'cellChatInference.R', table: 'cellchat.csv',
    errorCode: 'CELLCHAT_RESULT_WRITE_FAILED', label: 'cell-communication candidate table',
  },
};
// Input problems a runner reports in result.json (ok: false) instead of a table.
const TABLE_ANALYSIS_REPORTED_CODES = new Set([
  'CONDITION_METADATA_ABSENT',
  'CELLCHAT_ASSAY_UNAVAILABLE', 'CELLCHAT_DATABASE_OVERLAP_LOW', 'CELLCHAT_GROUPING_UNAVAILABLE',
  'CELLCHAT_GROUP_COUNT_INVALID', 'CELLCHAT_MIN_GROUP_CELLS', 'CELLCHAT_NORMALIZED_DATA_REQUIRED',
  'CELLCHAT_NO_ELIGIBLE_INTERACTIONS', 'CELLCHAT_PACKAGES_UNAVAILABLE', 'CELLCHAT_INPUT_INVALID',
]);
const SAFE_TOKEN = /^[A-Za-z0-9_.,:=@%+/-]+$/;
const SAFE_PATH = /^\/[A-Za-z0-9_./-]+$/;
const JOB_ID = /^job_[0-9a-f]+$/;
const ACTIVE_STATES = new Set(['PENDING', 'CONFIGURING', 'RUNNING', 'COMPLETING', 'SUSPENDED', 'REQUEUED', 'RESIZING', 'STAGE_OUT']);

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function slurmConfig(env = process.env) {
  const target = env.SLURM_SSH_TARGET || '';
  const transport = env.SLURM_TRANSPORT === 'local' ? 'local' : 'ssh';
  const enabled = transport === 'local' || /^[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+$/.test(target);
  const tokens = (value) => String(value || '').trim().split(/\s+/).filter(Boolean);
  const config = {
    enabled: enabled && SAFE_PATH.test(env.SLURM_REMOTE_ROOT || ''),
    transport,
    target,
    port: /^\d{1,5}$/.test(env.SLURM_SSH_PORT || '') ? env.SLURM_SSH_PORT : null,
    keyPath: env.SLURM_SSH_KEY || null,
    knownHosts: env.SLURM_SSH_KNOWN_HOSTS || null,
    remoteRoot: env.SLURM_REMOTE_ROOT || '',
    partition: env.SLURM_PARTITION || null,
    account: env.SLURM_ACCOUNT || null,
    qos: env.SLURM_QOS || null,
    rscript: tokens(env.SLURM_RSCRIPT || 'Rscript'),
    modules: tokens(env.SLURM_MODULES),
    pollSeconds: Math.min(600, Math.max(1, Number(env.SLURM_POLL_SECONDS) || 30)),
    name: env.SLURM_TARGET_NAME || 'slurm',
    // Agent sandbox runs on the cluster: the container command that isolates
    // the R process (for example "apptainer exec --containall --cleanenv
    // --no-home --network none --bind {work}:/work /path/cairn-r.sif"), and
    // that image's digest. {work} is replaced with the run's work directory.
    sandboxExec: tokens(env.SLURM_SANDBOX_EXEC),
    // Or let the app build the container command from an Apptainer image:
    // only the run's folder is mounted (read-only, with output, tmp and home
    // writable), the user's home is not, and if a node lacks Landlock the
    // container alone keeps writes inside the run folder.
    apptainerImage: SAFE_PATH.test(env.SLURM_APPTAINER_IMAGE || '') ? env.SLURM_APPTAINER_IMAGE : null,
    apptainer: SAFE_TOKEN.test(env.SLURM_APPTAINER || '') ? env.SLURM_APPTAINER : 'apptainer',
    apptainerNoNetwork: env.SLURM_APPTAINER_NO_NETWORK === '1',
    contained: false,
    sandboxImageDigest: /^sha256:[0-9a-f]{64}$/.test(env.SLURM_SANDBOX_IMAGE_DIGEST || '') ? env.SLURM_SANDBOX_IMAGE_DIGEST : null,
  };
  for (const [key, value] of Object.entries({ partition: config.partition, account: config.account, qos: config.qos })) {
    if (value && !SAFE_TOKEN.test(value)) config.enabled = false, config.invalid = key;
  }
  if (!config.rscript.length || !config.rscript.every((t) => SAFE_TOKEN.test(t))) config.enabled = false, config.invalid = 'rscript';
  if (!config.modules.every((t) => SAFE_TOKEN.test(t))) config.enabled = false, config.invalid = 'modules';
  if (!config.sandboxExec.length && config.apptainerImage) {
    config.sandboxExec = apptainerCommand(config);
    config.contained = true;
  }
  config.sandboxConfigured = config.enabled && config.sandboxExec.length > 0 && Boolean(config.sandboxImageDigest)
    && config.sandboxExec.every((t) => SAFE_TOKEN.test(t.replace('{work}', '/w')));
  return config;
}

function run(command, args, { input, timeoutMs = 120000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; if (stdout.length > 1e6) child.kill('SIGKILL'); });
    child.stderr.on('data', (chunk) => { stderr += chunk; if (stderr.length > 1e6) child.kill('SIGKILL'); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(Object.assign(codedError('SLURM_COMMAND_FAILED', `Cluster command failed (${code}).`), { stderr: stderr.slice(-2000) }));
    });
    if (input) child.stdin.end(input); else child.stdin.end();
  });
}

// SSH transport: commands run through the login node's shell with every argument
// single-quoted; files move with scp.
function sshTransport(config) {
  const sshOptions = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20'];
  if (config.port) sshOptions.push('-p', config.port);
  if (config.keyPath) sshOptions.push('-i', config.keyPath, '-o', 'IdentitiesOnly=yes');
  if (config.knownHosts) sshOptions.push('-o', `UserKnownHostsFile=${config.knownHosts}`, '-o', 'StrictHostKeyChecking=yes');
  const scpOptions = sshOptions.map((o) => (o === '-p' ? '-P' : o));
  return {
    exec: (argv, opts) => run('ssh', [...sshOptions, config.target, '--', argv.map(shellQuote).join(' ')], opts),
    put: (localPath, remotePath) => run('scp', [...scpOptions, '-q', localPath, `${config.target}:${remotePath}`], { timeoutMs: 3600000 }),
    get: (remotePath, localPath) => run('scp', [...scpOptions, '-q', `${config.target}:${remotePath}`, localPath], { timeoutMs: 3600000 }),
  };
}

// Local transport for development and tests: the "cluster" is this machine,
// with sbatch/sacct/scancel resolved from PATH.
function localTransport() {
  return {
    exec: (argv, opts) => run(argv[0], argv.slice(1), opts),
    put: async (localPath, remotePath) => { await fs.promises.mkdir(path.dirname(remotePath), { recursive: true }); await fs.promises.copyFile(localPath, remotePath); },
    get: async (remotePath, localPath) => { await fs.promises.copyFile(remotePath, localPath); },
  };
}

function wallTime(seconds) {
  const s = Math.max(60, Math.min(14 * 86400, Math.ceil(seconds)));
  const d = Math.floor(s / 86400);
  const hh = String(Math.floor((s % 86400) / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return d ? `${d}-${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

function jobScript(config, { jobId, runDir, resources, runner = 'hpc-runner.R' }) {
  const lines = [
    '#!/bin/bash',
    `#SBATCH --job-name=tro-${jobId}`,
    `#SBATCH --output=${runDir}/slurm.out`,
    `#SBATCH --cpus-per-task=${Math.max(1, Math.floor(resources.cpus))}`,
    `#SBATCH --mem=${Math.max(256, Math.floor(resources.memoryMiB))}M`,
    `#SBATCH --time=${wallTime(resources.maxWallSeconds)}`,
  ];
  if (config.partition) lines.push(`#SBATCH --partition=${config.partition}`);
  if (config.account) lines.push(`#SBATCH --account=${config.account}`);
  if (config.qos) lines.push(`#SBATCH --qos=${config.qos}`);
  lines.push('set -euo pipefail');
  if (config.modules.length) lines.push(`module load ${config.modules.join(' ')}`);
  lines.push(`cd ${runDir}`);
  lines.push(`exec ${config.rscript.join(' ')} ${runDir}/${runner} ${runDir}`);
  return `${lines.join('\n')}\n`;
}

// Job script for an agent sandbox run. The R process runs inside the
// operator's container command; the tarball of its output directory is made
// outside the container, after R exits successfully.
// Inside the container, R runs under r-backend/confine.py: the kernel
// (Landlock) refuses writes anywhere but the run's output, tmp and home
// folders inside its app-created work folder, for R and every process it
// starts. If the cluster cannot confine writes, the run fails (exit 78)
// rather than running unconfined. $HOME below is the submitting user's home
// as the job sees it, passed so the qualification can check it is hidden.
// Reads are confined too (system folders, R and its libraries, the run
// folder). In the app-built container, a node without Landlock still runs the
// job: the container's mounts are then the boundary (--contained-ok).
function confinedRscript(containerWork, script, { contained = false } = {}) {
  const cw = containerWork;
  return ['env', `TMPDIR=${cw}/tmp`, `HOME=${cw}/home`, `R_USER=${cw}/home`, 'CAIRN_ORIGINAL_HOME="$HOME"',
    ...(contained ? ['CAIRN_CONTAINED=1'] : []),
    'python3', `${cw}/confine.py`, '--write', `${cw}/output`, '--write', `${cw}/tmp`, '--write', `${cw}/home`,
    '--confine-reads', '--read', cw, ...(contained ? ['--contained-ok'] : []), '--',
    'Rscript', '--vanilla', `${cw}/${script}`, cw].join(' ');
}

// The container command the app builds from SLURM_APPTAINER_IMAGE. The run
// folder is mounted read-only at /work with only output, tmp and home
// writable over it; nothing else of the cluster's file systems is mounted.
// /tmp and /var/tmp inside come from {work}/ctmp.
function apptainerCommand(config) {
  return [config.apptainer, 'exec', '--containall', '--cleanenv', '--no-home', '--workdir', '{work}/ctmp',
    '--bind', '{work}:/work:ro', '--bind', '{work}/output:/work/output', '--bind', '{work}/tmp:/work/tmp',
    '--bind', '{work}/home:/work/home', ...(config.apptainerNoNetwork ? ['--net', '--network', 'none'] : []),
    config.apptainerImage];
}

function sandboxJobScript(config, { jobId, runDir, work, containerWork, resources }) {
  const exec = config.sandboxExec.map((t) => t.split('{work}').join(work));
  const lines = [
    '#!/bin/bash',
    `#SBATCH --job-name=tro-${jobId}`,
    `#SBATCH --output=${runDir}/slurm.out`,
    `#SBATCH --cpus-per-task=${Math.max(1, Math.floor(resources.cpus))}`,
    `#SBATCH --mem=${Math.max(256, Math.floor(resources.memoryMiB))}M`,
    `#SBATCH --time=${wallTime(resources.maxWallSeconds)}`,
  ];
  if (config.partition) lines.push(`#SBATCH --partition=${config.partition}`);
  if (config.account) lines.push(`#SBATCH --account=${config.account}`);
  if (config.qos) lines.push(`#SBATCH --qos=${config.qos}`);
  lines.push('set -euo pipefail');
  if (config.modules.length) lines.push(`module load ${config.modules.join(' ')}`);
  lines.push(`cd ${runDir}`);
  lines.push(`${exec.join(' ')} ${confinedRscript(containerWork, 'expert-runner.R', { contained: config.contained })}`);
  lines.push(`tar -czf ${runDir}/outputs.tar.gz -C ${work}/output .`);
  return `${lines.join('\n')}\n`;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => hash.update(c)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const { checkLogin } = require('./slurmLogin');

function createSlurmExecutor({ db, env = process.env, transport: injected } = {}) {
  const config = slurmConfig(env);
  const transport = injected || (config.transport === 'local' ? localTransport() : sshTransport(config));

  async function getDispatch(jobId) {
    const { rows } = await db.query('SELECT * FROM hpc_dispatches WHERE job_id = $1', [jobId]);
    return rows[0] || null;
  }
  async function saveDispatch(jobId, patch) {
    await db.query(
      `INSERT INTO hpc_dispatches (job_id, target, remote_dir, slurm_job_id, state)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (job_id) DO UPDATE SET
         slurm_job_id = COALESCE(EXCLUDED.slurm_job_id, hpc_dispatches.slurm_job_id),
         state = EXCLUDED.state, updated_at = now()`,
      [jobId, config.name, patch.remoteDir, patch.slurmJobId || null, patch.state]
    );
  }

  async function status() {
    if (!config.enabled) {
      return { name: config.name, kind: 'slurm', configured: false, available: false,
        reason: config.invalid ? `Invalid SLURM setting: ${config.invalid}.` : 'Slurm is not configured for this installation.' };
    }
    try {
      const out = await transport.exec(['sinfo', '-h', '-o', '%P %a %D'], { timeoutMs: 30000 });
      const partitions = out.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 50)
        .map((l) => { const [name, state, nodes] = l.split(/\s+/); return { name: name.replace(/\*$/, ''), default: name.endsWith('*'), state, nodes: Number(nodes) }; });
      const login = await checkLogin(config, transport, env);
      if (!login.allowed) {
        return { name: config.name, kind: 'slurm', configured: true, available: false, reason: login.reason, partition: config.partition, partitions, login };
      }
      return { name: config.name, kind: 'slurm', configured: true, available: true, partition: config.partition, partitions, login };
    } catch {
      return { name: config.name, kind: 'slurm', configured: true, available: false, reason: 'The cluster login node could not be reached.' };
    }
  }

  async function findExisting(jobId) {
    try {
      const out = await transport.exec(['squeue', '-h', '-n', `tro-${jobId}`, '-o', '%i']);
      const id = out.split('\n').map((l) => l.trim()).find((l) => /^\d+$/.test(l));
      if (id) return id;
    } catch { /* fall through to sacct */ }
    try {
      const out = await transport.exec(['sacct', '-n', '-X', '-P', '-S', 'now-7days', '--name', `tro-${jobId}`, '-o', 'JobID']);
      return out.split('\n').map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).pop() || null;
    } catch { return null; }
  }

  async function jobState(slurmJobId) {
    try {
      const out = await transport.exec(['sacct', '-n', '-X', '-P', '-j', slurmJobId, '-o', 'State']);
      const state = out.split('\n').map((l) => l.trim()).filter(Boolean).pop();
      if (state) return state.split(/\s+/)[0];
    } catch { /* fall back to squeue */ }
    try {
      const out = await transport.exec(['squeue', '-h', '-j', slurmJobId, '-o', '%T']);
      return out.trim() || null;
    } catch { return null; }
  }

  async function tail(runDir) {
    try { return (await transport.exec(['tail', '-n', '40', `${runDir}/slurm.out`])).slice(-4000); } catch { return ''; }
  }

  // Stages a run directory (once), submits it, and waits for a terminal state.
  // `stage(write)` copies the run's files; it is skipped when re-attaching.
  async function submitAndWait({ jobId, runDir, stage, heartbeat, log, isCanceled, failureLabel = 'Slurm output (tail)' }) {
    let dispatch = await getDispatch(jobId);
    let slurmJobId = dispatch?.slurm_job_id || null;
    if (!slurmJobId && dispatch) {
      slurmJobId = await findExisting(jobId);
      if (slurmJobId) await log({ level: 'info', message: `Re-attached to Slurm job ${slurmJobId}.` });
    }
    if (!slurmJobId) {
      const login = await checkLogin(config, transport, env);
      if (!login.allowed) throw codedError('SLURM_PERSONAL_LOGIN', login.reason);
      const staging = await fs.promises.mkdtemp(path.join(require('os').tmpdir(), 'tro-slurm-'));
      try {
        const write = async (name, text) => { const local = path.join(staging, name.replace(/\//g, '_')); await fs.promises.writeFile(local, text); await transport.put(local, `${runDir}/${name}`); };
        await stage(write);
      } finally {
        await fs.promises.rm(staging, { recursive: true, force: true });
      }
      await saveDispatch(jobId, { remoteDir: runDir, state: 'submitting' });
      const out = await transport.exec(['sbatch', '--parsable', `${runDir}/job.sh`]);
      slurmJobId = (out.trim().match(/^(\d+)/) || [])[1];
      if (!slurmJobId) throw codedError('SLURM_SUBMIT_FAILED', 'sbatch did not return a job id.');
      await log({ level: 'info', message: `Submitted Slurm job ${slurmJobId} (${config.name}).` });
    }
    await saveDispatch(jobId, { remoteDir: runDir, slurmJobId, state: 'submitted' });

    let canceled = false;
    let unknownPolls = 0;
    let lastState = null;
    for (;;) {
      try {
        await heartbeat();
      } catch (error) {
        // The claim was lost (job canceled or reaped): stop the cluster job too.
        await transport.exec(['scancel', slurmJobId]).catch(() => {});
        await saveDispatch(jobId, { remoteDir: runDir, slurmJobId, state: 'cancel_sent' }).catch(() => {});
        throw error;
      }
      if (!canceled && (await isCanceled())) {
        canceled = true;
        await transport.exec(['scancel', slurmJobId]).catch(() => {});
        await log({ level: 'warn', message: `Cancellation requested; sent scancel to Slurm job ${slurmJobId}.` });
      }
      const state = await jobState(slurmJobId);
      if (state && state !== lastState) {
        lastState = state;
        await saveDispatch(jobId, { remoteDir: runDir, slurmJobId, state: state.toLowerCase() });
        await log({ level: 'info', message: `Slurm job ${slurmJobId}: ${state}.` });
      }
      if (!state) {
        unknownPolls += 1;
        if (unknownPolls > 20) throw codedError('SLURM_STATE_UNKNOWN', 'The Slurm job state could not be determined.');
      } else if (state === 'COMPLETED') {
        break;
      } else if (!ACTIVE_STATES.has(state)) {
        const detail = await tail(runDir);
        if (detail) await log({ level: 'error', message: `${failureLabel}:\n${detail.slice(-1500)}` });
        throw codedError(canceled ? 'JOB_CANCELED' : 'SLURM_JOB_FAILED', `Slurm job ${slurmJobId} ended ${state}.`);
      }
      await sleep(config.pollSeconds * 1000);
    }
    return slurmJobId;
  }

  function runDirFor(jobId) {
    if (!config.enabled) throw codedError('SLURM_UNAVAILABLE', 'Slurm is not configured for this installation.');
    if (!JOB_ID.test(jobId)) throw codedError('INVALID_JOB_ID', 'Invalid job id.');
    return `${config.remoteRoot.replace(/\/+$/, '')}/${jobId}`;
  }

  // Runs the Seurat pipeline on the cluster and returns the R result body, after
  // copying the checkpoint to `checkpointPath` and verifying its checksum.
  async function runSeurat({ jobId, inputs, params, resources, checkpointPath, heartbeat, log, isCanceled, workflowTrust }) {
    const runDir = runDirFor(jobId);
    const slurmJobId = await submitAndWait({ jobId, runDir, heartbeat, log, isCanceled, stage: async (write) => {
      await transport.exec(['mkdir', '-p', `${runDir}/input`, `${runDir}/output`, `${runDir}/lib`]);
      for (const file of RUNNER_FILES) await transport.put(path.join(ROOT, file.local), `${runDir}/${file.remote}`);
      const manifest = [];
      for (const [index, input] of inputs.entries()) {
        const name = `input/input-${index}.h5`;
        await transport.put(input.localPath, `${runDir}/${name}`);
        manifest.push({ file: name, sample_name: input.sampleName, condition_name: input.conditionName,
          donor_code: input.donorCode, batch: input.batch });
      }
      await write('params.json', JSON.stringify(params));
      if (workflowTrust) await write('workflow-trust.json', JSON.stringify(workflowTrust));
      await write('inputs.json', JSON.stringify(manifest));
      await write('job.sh', jobScript(config, { jobId, runDir, resources }));
    } });

    const resultLocal = `${checkpointPath}.result.json`;
    await transport.get(`${runDir}/output/result.json`, resultLocal);
    let body;
    try { body = JSON.parse(await fs.promises.readFile(resultLocal, 'utf8')); } finally { await fs.promises.rm(resultLocal, { force: true }); }
    await fs.promises.mkdir(path.dirname(checkpointPath), { recursive: true });
    await transport.get(`${runDir}/output/checkpoint.rds`, checkpointPath);
    const expected = body?.checkpoint?.checksum_sha256;
    if (typeof expected !== 'string' || (await sha256File(checkpointPath)) !== expected) {
      await fs.promises.rm(checkpointPath, { force: true });
      throw codedError('CHECKPOINT_INTEGRITY_FAILED', 'The cluster checkpoint did not match its recorded checksum.');
    }
    await saveDispatch(jobId, { remoteDir: runDir, slurmJobId, state: 'collected' });
    return { body, slurmJobId };
  }

  // A table analysis (cluster markers, pathway enrichment, condition comparison,
  // CellChat) on the cluster: the
  // saved checkpoint is verified and copied up, the same analysis library the
  // R service uses runs there, and the table comes back to `tablePath` only
  // after its checksum matches what the runner recorded.
  async function runTableAnalysis({ kind, jobId, checkpoint, provider, params, resources, tablePath, heartbeat, log, isCanceled }) {
    const analysis = TABLE_ANALYSES[kind];
    if (!analysis) throw codedError('SLURM_UNAVAILABLE', 'This analysis does not run on the cluster.');
    const runDir = runDirFor(jobId);
    const opened = await provider.openVerifiedRead(checkpoint.internalStorageKey,
      { sizeBytes: checkpoint.sizeBytes, checksumSha256: checkpoint.checksumSha256 });
    let staged = false;
    const closeInput = async () => { if (!staged) { staged = true; await opened.handle.close(); } };
    const slurmJobId = await submitAndWait({ jobId, runDir, heartbeat, log, isCanceled, stage: async (write) => {
      await transport.exec(['mkdir', '-p', `${runDir}/input`, `${runDir}/output`, `${runDir}/lib`]);
      await transport.put(path.join(ROOT, 'r-backend', analysis.runner), `${runDir}/${analysis.runner}`);
      await transport.put(path.join(ROOT, 'r-backend', 'lib', analysis.lib), `${runDir}/lib/${analysis.lib}`);
      await transport.put(opened.path, `${runDir}/input/checkpoint.rds`);
      await closeInput();
      await write('params.json', JSON.stringify(params));
      await write('job.sh', jobScript(config, { jobId, runDir, resources, runner: analysis.runner }));
    } }).finally(closeInput);

    const resultLocal = `${tablePath}.result.json`;
    await fs.promises.mkdir(path.dirname(tablePath), { recursive: true });
    await transport.get(`${runDir}/output/result.json`, resultLocal);
    let body;
    try { body = JSON.parse(await fs.promises.readFile(resultLocal, 'utf8')); } finally { await fs.promises.rm(resultLocal, { force: true }); }
    if (body?.ok === false) {
      await saveDispatch(jobId, { remoteDir: runDir, slurmJobId, state: 'collected' });
      const reported = TABLE_ANALYSIS_REPORTED_CODES.has(body.code) ? body.code : analysis.errorCode;
      throw codedError(reported, `The ${analysis.label} could not be made from this saved analysis.`);
    }
    await transport.get(`${runDir}/output/${analysis.table}`, tablePath);
    const expected = body?.result?.checksum_sha256;
    if (typeof expected !== 'string' || (await sha256File(tablePath)) !== expected) {
      await fs.promises.rm(tablePath, { force: true });
      throw codedError(analysis.errorCode, `The ${analysis.label} did not match its recorded checksum.`);
    }
    await saveDispatch(jobId, { remoteDir: runDir, slurmJobId, state: 'collected' });
    return { body, slurmJobId };
  }

  function runMarkers({ markersPath, ...rest }) {
    return runTableAnalysis({ ...rest, kind: 'markers', tablePath: markersPath });
  }

  // Agent sandbox run (docs/spec.md phase 4) on the cluster. The R process runs
  // inside the operator's container command (SLURM_SANDBOX_EXEC) with the same
  // runner and helpers as the local Expert R container. Outputs come back as a
  // tarball that is listed, bounded, and re-validated here before anything is
  // stored; nothing on the cluster is trusted to have enforced the limits.
  // With `workflowOutputs` (a reviewed method or a workflow step) the run must
  // produce exactly those files; each is stored as <outputStorageKey>-<name>,
  // as the other sandboxes do, instead of one archive.
  async function runExpertR({ jobId, script, checkpointStorageKey, checkpointChecksumSha256, checkpointSizeBytes,
    privateInputs = [], outputStorageKey, workflowOutputs, profileId, resources, provider, heartbeat, log, isCanceled }) {
    if (!config.sandboxConfigured) throw codedError('SLURM_UNAVAILABLE', 'The cluster sandbox is not configured for this installation.');
    const declared = workflowOutputs && typeof workflowOutputs === 'object'
      ? Object.values(workflowOutputs).map((output) => String(output?.name || '')) : null;
    if (declared && (declared.length < 1 || declared.length > 8
        || declared.some((name) => !/^[a-z][a-z0-9-]{1,39}\.(rds|json|png)$/.test(name)))) {
      throw codedError('SANDBOX_REQUEST_INVALID', 'The method request is malformed.');
    }
    // Stored outputs of earlier runs (art_ ids), and for a workflow step the
    // earlier steps' outputs (eri_), are copied up like the checkpoint;
    // uploaded private files stay on the server.
    const allowedInput = declared ? /^(art|eri)_[0-9a-f]{24}$/ : /^art_[0-9a-f]{24}$/;
    if (privateInputs.some((input) => !allowedInput.test(String(input?.id || '')))) {
      throw codedError('SLURM_UNAVAILABLE', 'Private input files are not staged to the cluster.');
    }
    const { validateExpertRParams, EXPERT_R_PROFILE, SLURM_SANDBOX_POLICY_VERSION } = require('../expertR');
    const { collectOutputs, MAX_OUTPUT_BYTES, MAX_ARCHIVE_BYTES } = require('../expertSandboxBroker');
    const { scriptSha256 } = declared
      ? { scriptSha256: crypto.createHash('sha256').update(String(script)).digest('hex') }
      : validateExpertRParams({ profileId: EXPERT_R_PROFILE.id, script, inputIds: [] });
    const runDir = runDirFor(jobId);
    const work = `${runDir}/work`;
    const containerWork = config.sandboxExec.some((t) => t.includes('{work}')) ? '/work' : work;
    const opened = await provider.openVerifiedRead(checkpointStorageKey, { sizeBytes: checkpointSizeBytes, checksumSha256: checkpointChecksumSha256 });
    let staged = false;
    const closeInput = async () => { if (!staged) { staged = true; await opened.handle.close(); } };
    const remote = await remoteInputsForJob(jobId).catch(async (error) => { await closeInput(); throw error; });
    await submitAndWait({ jobId, runDir, heartbeat, log, isCanceled, failureLabel: 'R console (last lines)', stage: async (write) => {
      await transport.exec(['mkdir', '-p', `${work}/input/files`, `${work}/output`, `${work}/tmp`, `${work}/home`, `${work}/ctmp`]);
      await transport.put(path.join(ROOT, 'r-backend/expert-runner.R'), `${work}/expert-runner.R`);
      await transport.put(path.join(ROOT, 'r-backend/confine.py'), `${work}/confine.py`);
      await transport.put(opened.path, `${work}/input/checkpoint.rds`);
      await closeInput();
      await write('work/input/analysis.R', script);
      // Files from the sandbox's remote folders are copied on the cluster from
      // their verified real paths; the script reads them with input_path().
      const manifest = [];
      for (const input of privateInputs) {
        const opened = await provider.openVerifiedRead(input.internalStorageKey,
          { sizeBytes: input.sizeBytes, checksumSha256: input.checksumSha256 });
        const filename = `${input.id}${path.extname(input.originalFilename).toLowerCase()}`;
        try { await transport.put(opened.path, `${work}/input/files/${filename}`); } finally { await opened.handle.close(); }
        manifest.push({ id: input.id, name: input.originalFilename, filename,
          sizeBytes: input.sizeBytes, checksumSha256: input.checksumSha256 });
      }
      if (remote.inputs.length > 0) {
        const { createRemoteFileBrowser } = require('../agentSandbox/remoteFiles');
        const browser = createRemoteFileBrowser({ transport });
        for (const [position, entry] of remote.inputs.entries()) {
          const root = remote.roots.find((candidate) => candidate.name === entry.root);
          if (!root) throw codedError('REMOTE_ROOT_UNAVAILABLE', 'A remote input names a folder that is not in the sandbox.');
          const filename = `remote-${position}-${path.posix.basename(entry.path).replace(/[^A-Za-z0-9_.-]/g, '_')}`;
          const staged = await browser.stage(root, entry.path, `${work}/input/files/${filename}`);
          manifest.push({ id: `remote-${position}`, name: `${entry.root}/${entry.path}`, filename,
            sizeBytes: staged.sizeBytes, checksumSha256: staged.checksumSha256 });
          await db.query(
            `INSERT INTO agent_sandbox_remote_inputs (run_id, position, root_name, relative_path, size_bytes, checksum_sha256)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (run_id, position) DO NOTHING`,
            [remote.runId, position, entry.root, entry.path, staged.sizeBytes, staged.checksumSha256]);
          await log({ level: 'info', message: `Staged ${entry.root}/${entry.path} (${staged.sizeBytes} bytes, sha256 ${staged.checksumSha256.slice(0, 12)}…).` });
        }
      }
      await write('work/input/input-manifest.json', JSON.stringify(manifest));
      await transport.exec(['chmod', '-R', 'a-w', `${work}/input`, `${work}/expert-runner.R`, `${work}/confine.py`]);
      await write('job.sh', sandboxJobScript(config, { jobId, runDir, work, containerWork, resources }));
    } }).finally(closeInput);

    const listing = await transport.exec(['tar', '-tvzf', `${runDir}/outputs.tar.gz`], { timeoutMs: 300000 });
    let listed = 0;
    let listedBytes = 0;
    for (const line of listing.split('\n').filter(Boolean)) {
      const fields = line.trim().split(/\s+/);
      if (!['-', 'd'].includes(line[0])) throw codedError('EXPERT_R_RESULT_INVALID', 'The cluster outputs contain a link or special file.');
      if (line[0] === '-') { listed += 1; listedBytes += Number(fields[2]) || 0; }
    }
    if (listed > 50 || listedBytes > MAX_OUTPUT_BYTES) throw codedError('EXPERT_R_RESULT_INVALID', 'The cluster outputs exceed the sandbox limits.');
    const local = await fs.promises.mkdtemp(path.join(require('os').tmpdir(), 'tro-slurm-out-'));
    try {
      const fetched = path.join(local, 'fetched.tar.gz');
      await transport.get(`${runDir}/outputs.tar.gz`, fetched);
      if ((await fs.promises.stat(fetched)).size > MAX_ARCHIVE_BYTES) throw codedError('EXPERT_R_RESULT_INVALID', 'The cluster outputs exceed the sandbox limits.');
      const outputDir = path.join(local, 'output');
      await fs.promises.mkdir(outputDir);
      const extract = localTarCommand('extract', fetched, outputDir, ['--no-same-owner', '--no-same-permissions']);
      await run('tar', extract.args, { timeoutMs: 300000, cwd: extract.cwd });
      let outputs;
      try { outputs = await collectOutputs(outputDir); } catch (error) {
        throw codedError('EXPERT_R_RESULT_INVALID', `The cluster outputs were rejected: ${error.message}`);
      }
      const consoleTailFor = async () => (await tail(runDir)).slice(-4000);
      if (declared) {
        const produced = outputs.files.map((file) => file.relative).sort();
        if (produced.length !== declared.length || declared.some((name) => !produced.includes(name))) {
          throw codedError('EXPERT_R_RESULT_INVALID', 'The method did not produce exactly its declared outputs.');
        }
        const workflowFiles = [];
        for (const name of declared) {
          const storageKey = `${outputStorageKey}-${name}`;
          const stored = await provider.putFileFromPath(path.join(outputDir, name), storageKey);
          workflowFiles.push({ name, storageKey, sizeBytes: stored.sizeBytes, checksumSha256: stored.checksumSha256 });
        }
        const consoleTail = await consoleTailFor();
        await saveDispatch(jobId, { remoteDir: runDir, state: 'collected' });
        return {
          ok: true, saved: true, workflowFiles, scriptSha256, profileId, checkpointChecksumSha256,
          sandboxImageDigest: config.sandboxImageDigest, resourcePolicyVersion: SLURM_SANDBOX_POLICY_VERSION,
          ...(consoleTail ? { consoleTail } : {}),
        };
      }
      const archive = path.join(local, 'expert-r-outputs.tar.gz');
      const create = localTarCommand('create', archive, outputDir);
      await run('tar', create.args, { timeoutMs: 300000, cwd: create.cwd });
      const stored = await provider.putFileFromPath(archive, outputStorageKey);
      const consoleTail = (await tail(runDir)).slice(-4000);
      await saveDispatch(jobId, { remoteDir: runDir, state: 'collected' });
      return {
        ok: true, saved: true, checksumSha256: stored.checksumSha256, sizeBytes: stored.sizeBytes,
        nFiles: outputs.files.length, outputBytes: outputs.totalBytes,
        files: outputs.files.map((file) => ({ name: file.relative, sizeBytes: file.sizeBytes, checksumSha256: file.checksumSha256 })),
        scriptSha256, profileId: EXPERT_R_PROFILE.id, checkpointChecksumSha256,
        privateInputs: privateInputs.map((input) => ({ id: input.id, sizeBytes: input.sizeBytes, checksumSha256: input.checksumSha256 })),
        sandboxImageDigest: config.sandboxImageDigest, resourcePolicyVersion: SLURM_SANDBOX_POLICY_VERSION,
        ...(consoleTail ? { consoleTail } : {}),
      };
    } finally {
      await fs.promises.rm(local, { recursive: true, force: true });
    }
  }

  async function remoteInputsForJob(jobId) {
    const { rows } = await db.query(
      `SELECT r.id, r.remote_inputs_json, s.remote_roots_json FROM agent_sandbox_runs r
         JOIN agent_sandboxes s ON s.id = r.sandbox_id WHERE r.job_id = $1`, [jobId]).catch(() => ({ rows: [] }));
    const row = rows[0];
    return {
      runId: row?.id || null,
      inputs: Array.isArray(row?.remote_inputs_json) ? row.remote_inputs_json : [],
      roots: Array.isArray(row?.remote_roots_json) ? row.remote_roots_json : [],
    };
  }

  async function cancel(jobId) {
    const dispatch = await getDispatch(jobId);
    if (dispatch?.slurm_job_id) await transport.exec(['scancel', dispatch.slurm_job_id]).catch(() => {});
  }

  async function attestRuntime(){
    const code='p<-installed.packages(noCache=TRUE);p<-p[!duplicated(p[,"Package"]),,drop=FALSE];i<-Sys.getenv("CAIRN_RUNTIME_IMAGE_DIGEST");if(!nzchar(i)&&file.exists("/run/cairn/image-digest"))i<-readLines("/run/cairn/image-digest",warn=FALSE)[1];cat(jsonlite::toJSON(list(schema="cairn.workflow-runtime.v1",imageDigest=i,rVersion=as.character(getRversion()),packages=lapply(seq_len(nrow(p)),function(n)list(name=unname(p[n,"Package"]),version=unname(p[n,"Version"])))),auto_unbox=TRUE))';
    return JSON.parse(await transport.exec([...config.rscript,'--vanilla','-e',code]));
  }
  return {
    config, status, checkLogin: () => checkLogin(config, transport, env), runSeurat, runMarkers, runTableAnalysis, runExpertR, attestRuntime, cancel, transport, jobState, submitAndWait, runDirFor,
    jobScript: (args) => jobScript(config, args),
  };
}

module.exports = { createSlurmExecutor, slurmConfig, jobScript, sandboxJobScript, wallTime, shellQuote, confinedRscript };
