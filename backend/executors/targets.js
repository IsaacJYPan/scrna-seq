'use strict';

// Compute targets visible to people and agents: the local worker, plus the
// Slurm cluster when configured. Slurm reachability is probed with `sinfo` and
// cached briefly so status reads do not open an SSH connection every time.

const { createSlurmExecutor } = require('./slurm');
const { sandboxReadiness } = require('./slurmQualification');

// describeLocal(userId), when given, says where a user's "local" runs go: their
// connected computer, or none in runner-only mode.
function createTargetDirectory({ db, ttlMs = Number(process.env.COMPUTE_TARGET_STATUS_TTL_MS) || 60000, executor, describeLocal = null } = {}) {
  let cached = null;

  async function list(userId) {
    if (!cached || Date.now() - cached.at > ttlMs) {
      // Re-read the target configuration on each refresh.
      const slurm = executor || createSlurmExecutor({ db });
      const slurmStatus = await slurm.status();
      // Agent sandboxes may use the cluster only with a passing qualification.
      slurmStatus.sandbox = slurmStatus.configured
        ? await sandboxReadiness(db, slurm.config).catch(() => ({ ready: false, reason: 'Qualification status is unavailable.' }))
        : { ready: false, reason: slurmStatus.reason };
      cached = { at: Date.now(), slurm: slurmStatus };
    }
    return {
      schema: 'cairn.compute-targets.v1',
      checkedAt: new Date(cached.at).toISOString(),
      targets: [
        { name: 'local', kind: 'local', configured: true, available: true,
          description: 'The installation worker and R service.',
          ...(describeLocal && userId != null ? await describeLocal(userId).catch(() => ({})) : {}) },
        { ...cached.slurm, name: 'slurm',
          description: 'Slurm cluster through the configured login node.' },
      ],
    };
  }

  return { list };
}

module.exports = { createTargetDirectory };
