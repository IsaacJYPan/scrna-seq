#!/usr/bin/env node
// Thin agent client for the Cairn automation API (docs/spec.md 15.2).
//
// It holds no authority of its own: every rule is enforced by the server. The
// credential is read from CAIRN_AGENT_TOKEN or --token-file, never from
// argv (argv is visible to other local processes). JSON results go to stdout;
// diagnostics go to stderr. The command is always non-interactive.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const EXIT = Object.freeze({
  OK: 0, ERROR: 1, USAGE: 2, AUTH: 3, DENIED: 4, NOT_FOUND: 5, CONFLICT: 6, UNAVAILABLE: 7,
});
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_PATCH_BYTES = 262144;

const USAGE = `Usage: cairn <command> [options]

Commands:
  context                                   Show this agent's identity, sponsor, and limits
  project show     --project <id>           Bounded project summary
  datasets list    --project <id> [--limit N]
  runs list        --project <id> [--mine] [--limit N]
  workflows list   --project <id>           Approved workflow releases
  targets list     --project <id>           Compute targets (local, Slurm) and availability
  studies list     --project <id>
  studies show     --project <id> <study-id>
  plans create     --project <id> --study <id> --dataset <id> [--choice name=value ...] [--brief]
  plans show       --project <id> <plan-id> [--brief]
  runs submit      --project <id> --plan <plan-id> --digest <sha256> [--request-id <id>]
  runs status      --project <id> <run-id>
  runs results     --project <id> <run-id>
  runs cancel      --project <id> <run-id>
  runs inspect     --project <id> <run-id>  Cluster sizes, QC and PCA diagnostics, inspectable
                                            artifacts, and follow-on steps (results.inspect)
  runs artifact    --project <id> <run-id> <artifact-id> [--offset N] [--limit N]
                   [--table <name>] [--group <label>] [--sort <column>[:asc]] [--all] [--format png|svg|pdf] [--out <file>]
                   --all reads every page of a table (up to 50000 rows); --limit is at most 2000
                                            One table page, or a figure (saved with --out)
  notebook show    --project <id> [--tab <tab>]
  notebook add     --project <id> --tab <tab> (--text <markdown> | --file <path>) [--request-id <id>]
  reports list     --project <id>
  reports show     --project <id> <report-id>   Sections, versions and reviewer comments
  reports create   --project <id> --title <text> [--request-id <id>]
  reports write    --project <id> <report-id> --key <key> --heading <text>
                   (--text <markdown> | --file <path>) [--position N] [--request-id <id>]
                   [--figure <run-id>[=caption]]...  A figure run's plot (UMAP, dot plot, …)
                   [--figure <sandbox-run-id>/<file>[=caption]]...  A sandbox output file
  proposals create --project <id> --kind <code|method|workflow> --title <text>
                   [--summary <text>] [--patch <file>] [--request-id <id>]
  proposals list   --project <id> [--limit N]
  proposals show   --project <id> <proposal-id>

Environment:
  CAIRN_URL           Server origin (default http://127.0.0.1:3000)
  CAIRN_AGENT_TOKEN   Agent credential (or use --token-file <path>)

Output is JSON on stdout. Exit codes: 0 ok, 2 usage, 3 credential, 4 denied,
5 not found, 6 conflict or limit, 7 unavailable, 1 other.`;

export class UsageError extends Error {}

// --figure run_<id>[=caption] or --figure sbr_<id>/<file>[=caption].
export function parseFigureOption(value) {
  const eq = value.indexOf('=');
  const ref = (eq === -1 ? value : value.slice(0, eq)).trim();
  const caption = eq === -1 ? undefined : value.slice(eq + 1).trim();
  const withCaption = (figure) => (caption ? { ...figure, caption } : figure);
  if (/^run_[0-9a-f]{24}$/.test(ref)) return withCaption({ agentRunId: ref });
  const slash = ref.indexOf('/');
  if (slash > 0 && /^sbr_[0-9a-f]{24}$/.test(ref.slice(0, slash)) && ref.slice(slash + 1)) {
    return withCaption({ sandboxRunId: ref.slice(0, slash), file: ref.slice(slash + 1) });
  }
  throw new UsageError('--figure takes run_<id>[=caption] or sbr_<id>/<file>[=caption].');
}

export function parseArgs(argv) {
  const positional = [];
  const options = {};
  const flags = new Set(['help', 'json', 'mine', 'brief', 'all']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (name === 'token') throw new UsageError('Pass the credential with CAIRN_AGENT_TOKEN or --token-file, not on the command line.');
      if (flags.has(name)) { options[name] = true; continue; }
      const value = eq === -1 ? argv[i + 1] : arg.slice(eq + 1);
      if (value === undefined || (eq === -1 && value.startsWith('--'))) throw new UsageError(`--${arg.slice(2)} needs a value.`);
      if (eq === -1) i += 1;
      if (name === 'choice' || name === 'figure') (options[name] ||= []).push(value);
      else options[name] = value;
    } else {
      positional.push(arg);
    }
  }
  return { positional, options };
}

function requireOption(options, name) {
  if (typeof options[name] !== 'string' || options[name] === '') throw new UsageError(`--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required.`);
  return options[name];
}

function limitQuery(options) {
  if (options.limit === undefined) return '';
  if (!/^[1-9][0-9]{0,2}$/.test(options.limit)) throw new UsageError('--limit must be a number from 1 to 999.');
  return `?limit=${options.limit}`;
}

function projectPath(options) {
  const id = requireOption(options, 'project');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new UsageError('--project is not a valid project id.');
  return `/projects/${id}`;
}

function oneId(rest, pattern, label) {
  if (rest.length !== 1 || !pattern.test(rest[0])) throw new UsageError(`Give one ${label} id.`);
  return rest[0];
}

// --choice values: JSON literals (numbers, booleans, null, quoted strings) or bare strings.
export function parseChoice(text) {
  try {
    const value = JSON.parse(text);
    if (value === null || ['number', 'boolean', 'string'].includes(typeof value)) return value;
  } catch { /* bare string */ }
  return text;
}

// The default request id is derived from the content, so re-running the same
// command after a lost reply replays the original submission instead of
// creating a duplicate.
export function defaultRequestId(fields) {
  return `cli-${createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 40)}`;
}

const RUN_ID = /^run_[0-9a-f]{24}$/;
const REPORT_ID = /^rep_[0-9a-f]{24}$/;
const MAX_TEXT_BYTES = 65536;

// Markdown for notes and report sections, given inline or from a file.
function textOrFile(options, readFile) {
  if ((options.text === undefined) === (options.file === undefined)) throw new UsageError('Give exactly one of --text or --file.');
  const text = options.text !== undefined ? options.text : readFile(options.file);
  if (!text.trim()) throw new UsageError('The Markdown text is empty.');
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) throw new UsageError(`The Markdown text must be at most ${MAX_TEXT_BYTES} bytes.`);
  return text;
}

// A plan carries the full pinned runtime (every R package), which buries the
// two values a submission needs. --brief prints those and the next command.
export function briefPlan(data, projectId) {
  const plan = data?.plan || {};
  const planId = data?.id || data?.planId;
  const planDigest = data?.digest || data?.planDigest;
  return {
    schema: data?.schema, planId, planDigest, studyId: plan.study?.id ?? plan.studyId ?? null,
    release: plan.release ? { key: plan.release.key, version: plan.release.version, id: plan.release.id } : null,
    choices: plan.choices ?? null, runId: data?.runId ?? null,
    next: planId && planDigest ? `runs submit --project ${projectId} --plan ${planId} --digest ${planDigest}` : null,
  };
}

// A figure comes back base64-encoded (PNG, SVG or PDF). With --out it
// is written to that file and the printed JSON says where instead.
export function saveFigure(data, out, writeFile = writeFileSync) {
  if (!out || !data || (data.imageBase64 === undefined && data.blob === undefined)) return data;
  // Every format arrives base64-encoded.
  const bytes = Buffer.from(String(data.imageBase64 ?? data.blob), 'base64');
  writeFile(out, bytes, { mode: 0o600 });
  const { imageBase64: _image, blob: _blob, ...rest } = data;
  return { ...rest, savedTo: out, bytes: bytes.length };
}

export function buildRequest({ positional, options }, { readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  const [group, action, ...rest] = positional;
  if (!group || options.help) return { help: true };
  if (group === 'context' && action === undefined) return { method: 'GET', path: '/context' };
  if (group === 'project' && action === 'show') return { method: 'GET', path: projectPath(options) };
  if (group === 'datasets' && action === 'list') return { method: 'GET', path: `${projectPath(options)}/datasets${limitQuery(options)}` };
  if (group === 'runs' && action === 'list') {
    const query = [options.mine ? 'scope=mine' : '', limitQuery(options).slice(1)].filter(Boolean).join('&');
    return { method: 'GET', path: `${projectPath(options)}/runs${query ? `?${query}` : ''}` };
  }
  if (group === 'workflows' && action === 'list') return { method: 'GET', path: `${projectPath(options)}/workflows` };
  if (group === 'targets' && action === 'list') return { method: 'GET', path: `${projectPath(options)}/targets` };
  if (group === 'studies' && action === 'list') return { method: 'GET', path: `${projectPath(options)}/studies` };
  if (group === 'studies' && action === 'show') return { method: 'GET', path: `${projectPath(options)}/studies/${oneId(rest, /^study_[0-9a-f]{24}$/, 'study')}` };
  if (group === 'plans' && action === 'show') return { method: 'GET', path: `${projectPath(options)}/plans/${oneId(rest, /^plan_[0-9a-f]{24}$/, 'plan')}`, brief: !!options.brief };
  if (group === 'plans' && action === 'create') {
    const choices = {};
    for (const entry of options.choice || []) {
      const eq = entry.indexOf('=');
      if (eq < 1) throw new UsageError('--choice must be name=value.');
      choices[entry.slice(0, eq)] = parseChoice(entry.slice(eq + 1));
    }
    return { method: 'POST', path: `${projectPath(options)}/plans`, brief: !!options.brief,
      body: { studyId: requireOption(options, 'study'), datasetId: requireOption(options, 'dataset'), choices } };
  }
  if (group === 'runs' && action === 'submit') {
    const planId = requireOption(options, 'plan');
    const planDigest = requireOption(options, 'digest');
    // Derived from the plan, so re-running after a lost reply returns the original receipt.
    const requestId = options.requestId || defaultRequestId(['run', planId, planDigest]);
    return { method: 'POST', path: `${projectPath(options)}/runs`, body: { planId, planDigest, requestId } };
  }
  if (group === 'runs' && ['status', 'results', 'cancel'].includes(action)) {
    const id = oneId(rest, /^run_[0-9a-f]{24}$/, 'run');
    if (action === 'status') return { method: 'GET', path: `${projectPath(options)}/runs/${id}` };
    if (action === 'results') return { method: 'GET', path: `${projectPath(options)}/runs/${id}/results` };
    return { method: 'POST', path: `${projectPath(options)}/runs/${id}/cancel`, body: {} };
  }
  if (group === 'runs' && action === 'inspect') {
    return { method: 'GET', path: `${projectPath(options)}/runs/${oneId(rest, RUN_ID, 'run')}/inspection` };
  }
  if (group === 'runs' && action === 'artifact') {
    if (rest.length !== 2 || !RUN_ID.test(rest[0]) || !/^art_[a-f0-9]+$/.test(rest[1])) throw new UsageError('runs artifact needs a run id and an artifact id.');
    const query = new URLSearchParams();
    for (const name of ['offset', 'limit']) {
      if (options[name] === undefined) continue;
      if (!/^[0-9]{1,5}$/.test(options[name])) throw new UsageError(`--${name} must be a whole number.`);
      query.set(name, options[name]);
    }
    for (const name of ['table', 'group', 'format', 'sort']) if (options[name] !== undefined) query.set(name, options[name]);
    if (options.format !== undefined && !['png', 'svg', 'pdf'].includes(options.format)) throw new UsageError('--format must be png, svg or pdf.');
    if (options.all) {
      if (options.format !== undefined || options.out !== undefined) throw new UsageError('--all reads tables; it cannot be used with --format or --out.');
      if (options.offset !== undefined) throw new UsageError('--all starts at the first row; drop --offset.');
      query.set('limit', options.limit || '2000');
    }
    const qs = query.toString();
    return { method: 'GET', path: `${projectPath(options)}/runs/${rest[0]}/artifacts/${rest[1]}${qs ? `?${qs}` : ''}`,
      ...(options.out ? { out: options.out } : {}), ...(options.all ? { all: true } : {}) };
  }
  if (group === 'notebook' && action === 'show') {
    const tab = options.tab === undefined ? '' : `?tab=${encodeURIComponent(options.tab)}`;
    return { method: 'GET', path: `${projectPath(options)}/notebook${tab}` };
  }
  if (group === 'notebook' && action === 'add') {
    const base = projectPath(options);
    const tab = requireOption(options, 'tab');
    const markdown = textOrFile(options, readFile);
    return { method: 'POST', path: `${base}/notebook/notes`,
      body: { requestId: options.requestId || defaultRequestId([base, 'note', tab, markdown]), tab, markdown } };
  }
  if (group === 'reports' && action === 'list') return { method: 'GET', path: `${projectPath(options)}/reports` };
  if (group === 'reports' && action === 'show') return { method: 'GET', path: `${projectPath(options)}/reports/${oneId(rest, REPORT_ID, 'report')}` };
  if (group === 'reports' && action === 'create') {
    const base = projectPath(options);
    const title = requireOption(options, 'title');
    return { method: 'POST', path: `${base}/reports`, body: { requestId: options.requestId || defaultRequestId([base, 'report', title]), title } };
  }
  if (group === 'reports' && action === 'write') {
    const base = projectPath(options);
    const reportId = oneId(rest, REPORT_ID, 'report');
    const key = requireOption(options, 'key');
    const heading = requireOption(options, 'heading');
    const body = textOrFile(options, readFile);
    const section = { key, heading, body };
    if (options.figure) section.figures = options.figure.map(parseFigureOption);
    if (options.position !== undefined) {
      if (!/^[0-9]{1,3}$/.test(options.position)) throw new UsageError('--position must be a whole number.');
      section.position = Number(options.position);
    }
    section.requestId = options.requestId || defaultRequestId([base, reportId, key, heading, body, section.position ?? '', JSON.stringify(section.figures || [])]);
    return { method: 'POST', path: `${base}/reports/${reportId}/sections`, body: section };
  }
  if (group === 'proposals' && action === 'list') return { method: 'GET', path: `${projectPath(options)}/proposals${limitQuery(options)}` };
  if (group === 'proposals' && action === 'show') {
    if (rest.length !== 1 || !/^prop_[0-9a-f]{24}$/.test(rest[0])) throw new UsageError('proposals show needs one proposal id.');
    return { method: 'GET', path: `${projectPath(options)}/proposals/${rest[0]}` };
  }
  if (group === 'proposals' && action === 'create') {
    const base = projectPath(options);
    const kind = requireOption(options, 'kind');
    const title = requireOption(options, 'title');
    let patch;
    if (options.patch !== undefined) {
      patch = readFile(options.patch);
      if (Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) throw new UsageError(`--patch must be at most ${MAX_PATCH_BYTES} bytes.`);
    }
    const body = { kind, title };
    if (options.summary !== undefined) body.summary = options.summary;
    if (patch !== undefined) body.body = patch;
    body.requestId = options.requestId || defaultRequestId([base, kind, title, body.summary ?? '', patch ?? '']);
    return { method: 'POST', path: `${base}/proposals`, body };
  }
  throw new UsageError(`Unknown command: ${positional.join(' ')}`);
}

export function exitCodeFor(status) {
  if (status >= 200 && status < 300) return EXIT.OK;
  if (status === 401) return EXIT.AUTH;
  if (status === 403) return EXIT.DENIED;
  if (status === 404) return EXIT.NOT_FOUND;
  if (status === 409 || status === 413 || status === 429) return EXIT.CONFLICT;
  if (status === 501 || status === 503) return EXIT.UNAVAILABLE;
  if (status === 400) return EXIT.USAGE;
  return EXIT.ERROR;
}

export function readToken(options, env, readFile) {
  let token = env.CAIRN_AGENT_TOKEN;
  if (options.tokenFile) token = readFile(options.tokenFile).trim();
  if (!token) throw new UsageError('Set CAIRN_AGENT_TOKEN or pass --token-file.');
  if (!/^tro_agent_[A-Za-z0-9_-]{43}$/.test(token)) throw new UsageError('The agent credential is not in the expected format.');
  return token;
}

async function readBounded(response, maximum = MAX_RESPONSE_BYTES) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maximum) { await reader.cancel(); throw new Error('Response exceeded the size limit.'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Sends one automation API request. Returns { response, data } for any JSON
// reply, or { failure, exit } when there is no usable reply.
// A rate-limited request was not processed, so it is safe to send again: wait
// for the server's Retry-After (at most a minute) and retry, twice at most.
export async function sendRequest(request, options) {
  const wait = options.sleepImpl || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let reply = await sendOnce(request, options);
  for (let attempt = 0; attempt < 2 && reply.response?.status === 429; attempt += 1) {
    const seconds = Number(reply.response.headers?.get?.('retry-after'));
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 60) break;
    (options.stderr || process.stderr).write(`cairn: rate limited; retrying in ${seconds}s\n`);
    await wait(Math.max(1, seconds) * 1000);
    reply = await sendOnce(request, options);
  }
  return reply;
}

async function sendOnce(request, { env = process.env, token, fetchImpl = globalThis.fetch }) {
  let origin;
  try {
    origin = new URL(env.CAIRN_URL || 'http://127.0.0.1:3000');
  } catch {
    return { failure: 'CAIRN_URL is not a valid URL.', exit: EXIT.USAGE };
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  if (origin.protocol !== 'https:' && !local) {
    return { failure: 'refusing to send a credential over plain HTTP to a non-local server.', exit: EXIT.USAGE };
  }
  const url = new URL(`/api/automation/v1${request.path}`, origin);
  let response;
  try {
    response = await fetchImpl(url, {
      method: request.method,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(request.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: request.body ? JSON.stringify(request.body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    // The outcome of a submission is unknown; repeating the same request
    // reuses the same request id and returns the original receipt.
    return { failure: 'the server could not be reached; the outcome is unknown. Re-run the same command to check.', exit: EXIT.UNAVAILABLE };
  }
  let text;
  const maximum = request.method === 'GET' && /^\/projects\/[^/]+\/runs\/[^/]+\/artifacts\//.test(request.path) ? 6 * 1024 * 1024 : MAX_RESPONSE_BYTES;
  try { text = await readBounded(response, maximum); } catch (error) { return { failure: error.message, exit: EXIT.ERROR }; }
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (data === null || typeof data !== 'object') {
    return { failure: `unexpected response (HTTP ${response.status}).`, exit: EXIT.ERROR };
  }
  return { response, data };
}

// Follows a table's pages from the first reply until hasMore is false.
const MAX_ALL_ROWS = 50000;
async function readAllPages(request, first, context) {
  const rows = [...(first.rows || [])];
  let page = first;
  while (page.hasMore && rows.length < MAX_ALL_ROWS) {
    const url = new URL(request.path, 'http://x');
    url.searchParams.set('offset', String((page.offset || 0) + (page.limit || page.rows.length)));
    const reply = await sendRequest({ ...request, path: `${url.pathname}${url.search}` }, context);
    if (reply.failure) return reply;
    if (!reply.response.ok) return { failure: `${reply.data.code || reply.response.status}: ${reply.data.error || 'page request failed'}`, exit: exitCodeFor(reply.response.status) };
    page = reply.data;
    rows.push(...(page.rows || []));
  }
  const { offset: _o, limit: _l, hasMore: _h, ...rest } = first;
  return { data: { ...rest, rows: rows.slice(0, MAX_ALL_ROWS), returnedRows: Math.min(rows.length, MAX_ALL_ROWS),
    complete: !page.hasMore && rows.length <= MAX_ALL_ROWS } };
}

function projectIdFromPath(path) {
  return (path.match(/^\/projects\/([^/]+)/) || [])[1] || '<project>';
}

export async function run(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr,
  fetchImpl = globalThis.fetch, readFile = (p) => readFileSync(p, 'utf8'), sleepImpl } = {}) {
  let request;
  let token;
  try {
    const parsed = parseArgs(argv);
    request = buildRequest(parsed, { readFile });
    if (request.help) { stderr.write(`${USAGE}\n`); return parsed.options.help ? EXIT.OK : EXIT.USAGE; }
    token = readToken(parsed.options, env, readFile);
  } catch (error) {
    if (error instanceof UsageError) { stderr.write(`cairn: ${error.message}\n`); return EXIT.USAGE; }
    stderr.write(`cairn: ${error.code === 'ENOENT' ? 'file not found' : 'could not read input'}\n`);
    return EXIT.USAGE;
  }
  const reply = await sendRequest(request, { env, token, fetchImpl, stderr, sleepImpl });
  if (reply.failure) { stderr.write(`cairn: ${reply.failure}\n`); return reply.exit; }
  const { response } = reply;
  let { data } = reply;
  if (response.ok && request.all) {
    const all = await readAllPages(request, data, { env, token, fetchImpl, stderr, sleepImpl });
    if (all.failure) { stderr.write(`cairn: ${all.failure}\n`); return all.exit; }
    data = all.data;
  }
  if (response.ok && request.brief) data = briefPlan(data, projectIdFromPath(request.path));
  if (response.ok && request.out) {
    try { data = saveFigure(data, request.out); } catch { stderr.write('cairn: could not write --out file\n'); return EXIT.ERROR; }
  }
  stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  if (response.ok && data && data.failure && data.failure.code) {
    stderr.write(`cairn: run failed: ${data.failure.code}: ${data.failure.message || ''}\n`);
  }
  if (!response.ok) stderr.write(`cairn: ${data.code || `HTTP ${response.status}`}: ${data.error || 'request failed'}\n`);
  return exitCodeFor(response.status);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  run(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
