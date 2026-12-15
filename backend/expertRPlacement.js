'use strict';

// Where a custom R job (expert R, a workflow step, a reviewed method) runs.
// A user's default compute runner takes it when it can: reviewed code runs on
// any runner, agent- or user-written R only where the runner's kernel can
// confine its writes (Linux). Otherwise the server's container sandbox runs it,
// when that is set up. The runner refuses at run time anything it cannot
// confine, so this only decides early and explains.

const { expertRPolicyEnabled, expertRSandboxEnabled } = require('./expertR');

async function defaultRunnerFor(query, userId) {
  const { rows } = await query(
    `SELECT r.id, r.name, r.platform, r.allows_unconfined_r FROM users u
       JOIN compute_runners r ON r.id = u.default_runner_id AND r.revoked_at IS NULL
      WHERE u.id = $1`,
    [Number(userId)]).catch(() => ({ rows: [] }));
  if (!rows[0]) return null;
  return {
    id: rows[0].id,
    name: rows[0].name,
    canConfine: /^linux/i.test(String(rows[0].platform || '')),
    // The owner allowed their own R console code to run there unconfined.
    allowsUnconfinedR: rows[0].allows_unconfined_r === true,
  };
}

/**
 * @returns {Promise<{available: boolean, onRunner: boolean, runner: object|null, reason?: string}>}
 */
async function expertRPlacement(query, userId, { freeForm = true, env = process.env, demoMode = false, byPerson = false } = {}) {
  if (demoMode || !expertRPolicyEnabled(env)) {
    return { available: false, onRunner: false, runner: null, reason: 'Custom R is not enabled on this installation.' };
  }
  const runner = await defaultRunnerFor(query, userId);
  if (runner && (!freeForm || runner.canConfine || (byPerson && runner.allowsUnconfinedR))) return { available: true, onRunner: true, runner };
  if (expertRSandboxEnabled(env)) return { available: true, onRunner: false, runner };
  return {
    available: false, onRunner: false, runner,
    reason: runner
      ? `"${runner.name}" is not a Linux computer, so it cannot confine custom R, and this server has no isolated R sandbox.${byPerson
        ? ' To run your own R there anyway, turn on "Run my own R console code here" in the Cairn app on that computer, or run "cairn-runner allow-unconfined-r" there.'
        : ''}`
      : 'Connect a computer on the Compute page to run custom R there; this server has no isolated R sandbox.',
  };
}

module.exports = { defaultRunnerFor, expertRPlacement };
