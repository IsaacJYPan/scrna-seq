'use strict';

const http = require('http');
const https = require('https');
const { EXPERT_R_PROFILE, EXPERT_R_RESOURCE_POLICY_VERSION, expertRSandboxEnabled } = require('./expertR');
const { validateEnvironmentReference } = require('./rEnvironment');
const { validatePrivateRArtifactPolicy } = require('./privateRArtifactPolicy');

const DENIED_CAPABILITY = 'expert_r.denied';
const EXECUTE_CAPABILITY = 'expert_r.execute';
const WRITE_ROLES = Object.freeze(['owner', 'admin', 'analyst']);

function expertRAccessPolicy(env = process.env) {
  // Open development mode (backend/openDevelopment.js): every project member
  // who may run analyses may run isolated R, unless a policy is set explicitly.
  const open = env.CAIRN_OPEN_DEVELOPMENT === '1'
    && !['public', 'demo'].includes(String(env.APP_DEPLOYMENT_MODE || '').toLowerCase());
  const value = env.EXPERT_R_ACCESS_POLICY || (open ? 'project-roles' : 'approved-accounts');
  return ['approved-accounts', 'project-roles'].includes(value) ? value : 'disabled';
}

// Callers supply only fixed SQL identifiers/placeholders, never request data.
function expertRAccessSql(userExpression, projectExpression = null, env = process.env,
  grantExpression = `'${EXECUTE_CAPABILITY}'`) {
  const policy = expertRAccessPolicy(env);
  const roleAccess = `(${policy === 'project-roles' ? 'TRUE' : 'FALSE'} AND EXISTS (
    SELECT 1 FROM project_members expert_pm
    WHERE expert_pm.user_id = ${userExpression}
      ${projectExpression ? `AND expert_pm.project_id = ${projectExpression}` : ''}
      AND expert_pm.role IN ('owner', 'admin', 'analyst')
  ))`;
  return `(${policy === 'disabled' ? 'FALSE' : 'TRUE'}
    AND EXISTS (SELECT 1 FROM users expert_user WHERE expert_user.id = ${userExpression}
      AND expert_user.is_demo_guest = FALSE)
    AND NOT EXISTS (SELECT 1 FROM platform_capabilities expert_deny
      WHERE expert_deny.user_id = ${userExpression} AND expert_deny.capability = '${DENIED_CAPABILITY}')
    AND (EXISTS (SELECT 1 FROM platform_capabilities expert_grant
      WHERE expert_grant.user_id = ${userExpression} AND expert_grant.capability = ${grantExpression})
      OR ${roleAccess}))`;
}

function probeExpertRRuntime(env = process.env, { timeoutMs = 1500, readiness = false } = {}) {
  if (!expertRSandboxEnabled(env)) return Promise.resolve({ state: 'not-configured' });
  return new Promise((resolve) => {
    const url = new URL(readiness ? '/readiness' : '/capabilities', env.EXPERT_R_SANDBOX_URL);
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.get(url, {
      headers: { Authorization: `Bearer ${env.EXPERT_R_SANDBOX_TOKEN}` },
    }, (response) => {
      if (readiness && response.statusCode !== 200) {
        const state = [401, 403].includes(response.statusCode) ? 'authentication-failed'
          : response.statusCode === 503 ? 'unavailable' : 'incompatible';
        resolve({ state }); response.destroy(); request.destroy(); return;
      }
      let size = 0; const chunks = [];
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 16384) { resolve({ state: 'incompatible' }); request.destroy(); }
        else chunks.push(chunk);
      });
      response.on('error', () => resolve({ state: 'unreachable' }));
      response.on('end', () => {
        let result;
        try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* invalid below */ }
        if (response.statusCode !== 200 || result?.status !== 'ok'
            || result.profileId !== EXPERT_R_PROFILE.id
            || result.resourcePolicyVersion !== EXPERT_R_RESOURCE_POLICY_VERSION
            || !/^sha256:[0-9a-f]{64}$/.test(result.sandboxImageDigest || '')) {
          resolve({ state: 'incompatible' }); return;
        }
        let environment;
        try {
          environment = validateEnvironmentReference(result.environment);
          if (environment.profileId !== result.profileId || environment.imageDigest !== result.sandboxImageDigest) throw new Error('Inconsistent environment');
        } catch { resolve({ state: 'incompatible' }); return; }
        let privateRArtifactPolicy;
        try { privateRArtifactPolicy = validatePrivateRArtifactPolicy(result.privateRArtifactPolicy); } catch { /* Legacy bounds remain available. */ }
        resolve({ state: readiness && result.readiness?.state !== 'ready'
          ? result.readiness?.state === 'unknown' ? 'unknown' : 'unavailable' : 'ready',
          profileId: result.profileId, imageDigest: result.sandboxImageDigest,
          resourcePolicyVersion: result.resourcePolicyVersion, environment,
          persistentKernel: result.persistentKernel === true,
          persistentKernelInterrupt: result.persistentKernelInterrupt === true,
          persistentKernelPublications: result.persistentKernelPublications === true,
          persistentKernelStreamedPublications: result.persistentKernelStreamedPublications === true,
          ...(privateRArtifactPolicy ? { privateRArtifactPolicy } : {}),
          ...(readiness ? { readiness: result.readiness } : {}) });
      });
    });
    const deadline = setTimeout(() => { resolve({ state: 'unreachable' }); request.destroy(); }, timeoutMs);
    deadline.unref?.();
    request.on('close', () => clearTimeout(deadline));
    request.on('error', () => resolve({ state: 'unreachable' }));
  });
}

function probeExpertRReadiness(env = process.env, { timeoutMs = 1500 } = {}) {
  return probeExpertRRuntime(env, { timeoutMs, readiness: true });
}

function expertRStatus({ canExecuteExpertR, runtime, revoked = false, demoMode = false, env = process.env }) {
  let state = runtime.state;
  if (demoMode) state = 'demo-disabled';
  else if (revoked) state = 'access-revoked';
  else if (state === 'ready' && !canExecuteExpertR) state = 'access-required';
  return { state, accessPolicy: expertRAccessPolicy(env), canExecute: canExecuteExpertR === true,
    runtime: state === 'ready' && canExecuteExpertR === true ? runtime : { state: runtime.state },
    setupCommand: 'node scripts/configure-private-r.js --help' };
}

module.exports = { DENIED_CAPABILITY, WRITE_ROLES, expertRAccessPolicy, expertRAccessSql, probeExpertRRuntime, probeExpertRReadiness, expertRStatus };
