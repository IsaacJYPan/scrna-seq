'use strict';
// CPU seconds a run counts against an agent's budget. While a run is queued or
// running it holds its whole reservation (CPUs x maximum wall time). Once it
// ends (completed, failed, or canceled) it counts only the CPU time it actually
// held, never more than the reservation, so short and failed runs give the
// rest back.

const ENDED = `('completed', 'failed', 'canceled')`;

function heldSeconds(job) {
  const end = `COALESCE(${job}.completed_at, ${job}.canceled_at, ${job}.updated_at)`;
  return `GREATEST(0, CEIL(EXTRACT(EPOCH FROM (${end} - COALESCE(${job}.started_at, ${end})))))`;
}

function chargedSql(run, cpus) {
  return `(SELECT CASE WHEN cj.status IN ${ENDED}
      THEN LEAST(${run}.reserved_cpu_seconds, (${cpus}) * ${heldSeconds('cj')})::bigint
      ELSE ${run}.reserved_cpu_seconds END
    FROM jobs cj WHERE cj.id = ${run}.job_id)`;
}

// For an agent_runs row aliased `run`.
function chargedAgentRunCpuSql(run = 'agent_runs') {
  return chargedSql(run, `${run}.reserved_cpus`);
}

// For an agent_sandbox_runs row aliased `run` (local sandboxes run on 2 CPUs).
function chargedSandboxRunCpuSql(run = 'agent_sandbox_runs') {
  return chargedSql(run,
    `SELECT CASE WHEN s.execution_target = 'slurm' THEN s.run_cpus ELSE 2 END FROM agent_sandboxes s WHERE s.id = ${run}.sandbox_id`);
}

// Everything one delegation is charged for: approved-workflow runs plus sandbox runs.
function delegationChargedCpuSql(delegationParam) {
  return `((SELECT COALESCE(SUM(${chargedAgentRunCpuSql('car')}), 0) FROM agent_runs car WHERE car.delegation_id = ${delegationParam})
    + (SELECT COALESCE(SUM(${chargedSandboxRunCpuSql('csr')}), 0) FROM agent_sandbox_runs csr WHERE csr.delegation_id = ${delegationParam}))::bigint`;
}

module.exports = { chargedAgentRunCpuSql, chargedSandboxRunCpuSql, delegationChargedCpuSql };
