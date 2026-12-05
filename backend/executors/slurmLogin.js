'use strict';

// Is the cluster login Cairn uses a dedicated service account, or a person's
// own login? The server keeps an SSH key for this login, so with a person's
// login anyone who takes over the server can do everything that person can do
// on the cluster: read their files, use their allocations and reach other
// hosts with their keys. On many HPC systems a separate account is hard to
// get, so a personal login is allowed, but only once someone says so with
// SLURM_PERSONAL_LOGIN=1; until then Cairn submits no jobs.

const fs = require('fs');
const { spawnSync } = require('child_process');

const TTL_MS = 60 * 60 * 1000;
const ERROR_TTL_MS = 5 * 60 * 1000;
const cache = new Map();

// Read-only: counts, never file contents. $1 is the base64 part of the public
// key Cairn uses, to find its own line in authorized_keys.
const PROBE_SH = `
u=$(id -un 2>/dev/null); echo "user=$u"
n=0; for f in .bash_history .zsh_history .history .local/share/fish/fish_history; do [ -s "$HOME/$f" ] && n=$((n+1)); done; echo "history=$n"
k=0; for f in id_rsa id_ed25519 id_ecdsa id_ecdsa_sk id_ed25519_sk id_dsa; do [ -f "$HOME/.ssh/$f" ] && k=$((k+1)); done; echo "private_keys=$k"
a=0; [ -f "$HOME/.ssh/authorized_keys" ] && a=$(grep -cE '^[^#[:space:]]' "$HOME/.ssh/authorized_keys" 2>/dev/null); echo "authorized_keys=$a"
if [ -n "$1" ] && [ -f "$HOME/.ssh/authorized_keys" ]; then
  line=$(grep -F -- "$1" "$HOME/.ssh/authorized_keys" 2>/dev/null | head -n 1)
  opts=\${line%%ssh-*}; opts=\${opts%%ecdsa-*}; opts=\${opts%%sk-*}
  case "$opts" in *from=*) echo "key_from=1";; esac
  case "$opts" in *restrict*|*no-pty*) echo "key_restricted=1";; esac
  [ -n "$line" ] && echo "key_found=1"
fi
echo "done=1"
`;

function publicKeyBlob(keyPath) {
  if (!keyPath) return '';
  let text = '';
  try { text = fs.readFileSync(`${keyPath}.pub`, 'utf8'); } catch {
    const derived = spawnSync('ssh-keygen', ['-y', '-P', '', '-f', keyPath], { encoding: 'utf8', timeout: 10000 });
    text = derived.status === 0 ? derived.stdout : '';
  }
  const blob = text.trim().split(/\s+/)[1] || '';
  return /^[A-Za-z0-9+/=]{40,}$/.test(blob) ? blob : '';
}

function parseProbe(out) {
  const facts = {};
  for (const line of String(out).split('\n')) {
    const match = line.trim().match(/^([a-z_]+)=(.*)$/);
    if (match) facts[match[1]] = match[2];
  }
  return facts;
}

// Turns probe facts into a verdict. Pure, so it can be tested directly.
function assessLogin(facts, { keyPath, acknowledged }) {
  const signals = [];
  if (!keyPath) signals.push('the server logs in with its default SSH keys or agent rather than a key made for Cairn (set SLURM_SSH_KEY)');
  if (Number(facts.history) > 0) signals.push('the account has shell history, so a person logs in to it');
  if (Number(facts.private_keys) > 0) signals.push('the account holds SSH private keys in ~/.ssh that can log in to other hosts');
  if (Number(facts.authorized_keys) > 1) signals.push(`${facts.authorized_keys} keys can log in to the account, not only Cairn's`);
  const personal = signals.length > 0;
  const keyLimited = facts.key_from === '1';
  const advice = [];
  if (keyPath && facts.key_found === '1' && !keyLimited) {
    advice.push('Limit Cairn\'s key in ~/.ssh/authorized_keys on the cluster to the server\'s address: from="<server IP>",no-agent-forwarding,no-port-forwarding,no-X11-forwarding,no-pty ssh-ed25519 AAAA...');
  }
  const base = { checked: true, user: facts.user || null, personal, acknowledged: Boolean(acknowledged), signals, keyLimitedToServer: keyLimited, advice };
  if (!personal) return { ...base, allowed: true, summary: 'Dedicated login: no signs that a person uses this account.' };
  if (acknowledged) {
    return { ...base, allowed: true,
      summary: 'Personal login accepted (SLURM_PERSONAL_LOGIN=1). Anyone who controls the Cairn server can act as this person on the cluster.' };
  }
  return { ...base, allowed: false,
    reason: `The cluster login${facts.user ? ` "${facts.user}"` : ''} looks like a person's own account: ${signals.join('; ')}. `
      + 'Use a dedicated service account, or set SLURM_PERSONAL_LOGIN=1 to accept that the Cairn server can act as this person on the cluster.' };
}

async function checkLogin(config, transport, env = process.env) {
  const acknowledged = env.SLURM_PERSONAL_LOGIN === '1';
  if (config.transport === 'local') {
    return { checked: false, allowed: true, personal: false, acknowledged, signals: [], advice: [], summary: 'The cluster is this machine; no SSH login is used.' };
  }
  const key = `${config.target}|${config.port || ''}|${config.keyPath || ''}|${acknowledged}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.expires) return hit.value;
  let value;
  try {
    const out = await transport.exec(['sh', '-c', PROBE_SH, 'cairn-login-check', publicKeyBlob(config.keyPath)], { timeoutMs: 30000 });
    const facts = parseProbe(out);
    if (facts.done !== '1') throw new Error('incomplete answer');
    value = assessLogin(facts, { keyPath: config.keyPath, acknowledged });
    cache.set(key, { value, expires: Date.now() + TTL_MS });
  } catch (error) {
    // Unknown is not a refusal: if the login node is unreachable, status
    // already reports that.
    value = { checked: false, allowed: true, personal: null, acknowledged, signals: [], advice: [],
      summary: `The login account could not be checked (${String(error.message || error).split('\n')[0].slice(0, 200)}).` };
    cache.set(key, { value, expires: Date.now() + ERROR_TTL_MS });
  }
  return value;
}

function clearLoginCache() { cache.clear(); }

module.exports = { checkLogin, assessLogin, parseProbe, publicKeyBlob, clearLoginCache, PROBE_SH };
