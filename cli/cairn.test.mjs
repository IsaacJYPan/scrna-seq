import { describe, it, expect } from 'vitest';
import { parseArgs, buildRequest, run, EXIT, defaultRequestId, parseChoice, briefPlan, saveFigure, parseFigureOption } from './cairn.mjs';

const TOKEN = `tro_agent_${'A'.repeat(43)}`;

function sink() {
  const chunks = [];
  return { write: (c) => { chunks.push(String(c)); return true; }, text: () => chunks.join('') };
}

describe('cairn CLI', () => {
  it('refuses credentials on the command line', () => {
    expect(() => parseArgs(['context', '--token', TOKEN])).toThrow(/CAIRN_AGENT_TOKEN/);
  });

  it('derives a stable request id so a re-run replays instead of duplicating', () => {
    const args = ['proposals', 'create', '--project', 'proj_1', '--kind', 'code', '--title', 'T', '--patch', 'p.diff'];
    const a = buildRequest(parseArgs(args), { readFile: () => 'diff' });
    const b = buildRequest(parseArgs(args), { readFile: () => 'diff' });
    expect(a.body.requestId).toBe(b.body.requestId);
    expect(a.body.requestId).toMatch(/^cli-[0-9a-f]{40}$/);
    const c = buildRequest(parseArgs(args), { readFile: () => 'other' });
    expect(c.body.requestId).not.toBe(a.body.requestId);
    expect(defaultRequestId(['x'])).toBe(defaultRequestId(['x']));
  });

  it('builds only automation API requests', () => {
    expect(buildRequest(parseArgs(['datasets', 'list', '--project', 'proj_1', '--limit', '5'])))
      .toEqual({ method: 'GET', path: '/projects/proj_1/datasets?limit=5' });
    expect(() => buildRequest(parseArgs(['datasets', 'list', '--project', '../x']))).toThrow(/valid project/);
    expect(() => buildRequest(parseArgs(['shell', 'exec']))).toThrow(/Unknown command/);
  });

  it('sends the credential as a bearer header, prints JSON, and maps exit codes', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ error: 'nope', code: 'SCOPE_DENIED' }), { status: 403 });
    };
    const stdout = sink(); const stderr = sink();
    const code = await run(['datasets', 'list', '--project', 'proj_1'], {
      env: { CAIRN_AGENT_TOKEN: TOKEN, CAIRN_URL: 'http://127.0.0.1:9' }, stdout, stderr, fetchImpl,
    });
    expect(code).toBe(EXIT.DENIED);
    expect(calls[0].url).toBe('http://127.0.0.1:9/api/automation/v1/projects/proj_1/datasets');
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(stdout.text()).code).toBe('SCOPE_DENIED');
    expect(stdout.text() + stderr.text()).not.toContain(TOKEN);
  });

  it('refuses plain HTTP to remote hosts and reports unknown outcomes on network failure', async () => {
    const stderr = sink();
    expect(await run(['context'], { env: { CAIRN_AGENT_TOKEN: TOKEN, CAIRN_URL: 'http://lab.example.org' },
      stdout: sink(), stderr, fetchImpl: async () => { throw new Error('unreachable'); } })).toBe(EXIT.USAGE);
    expect(stderr.text()).toMatch(/plain HTTP/);
    const err2 = sink();
    expect(await run(['context'], { env: { CAIRN_AGENT_TOKEN: TOKEN }, stdout: sink(), stderr: err2,
      fetchImpl: async () => { throw new Error('reset'); } })).toBe(EXIT.UNAVAILABLE);
    expect(err2.text()).toMatch(/outcome is unknown/);
  });

  it('builds plan and run requests with typed choices and stable request ids', () => {
    const planReq = buildRequest(parseArgs(['plans', 'create', '--project', 'proj_1', '--study', 'study_x', '--dataset', 'ds_1',
      '--choice', 'clusterResolution=0.8', '--choice', 'normalizationMethod=SCTransform', '--choice', 'seed=null']));
    expect(planReq.body).toEqual({ studyId: 'study_x', datasetId: 'ds_1',
      choices: { clusterResolution: 0.8, normalizationMethod: 'SCTransform', seed: null } });
    expect(parseChoice('true')).toBe(true);
    expect(parseChoice('{"a":1}')).toBe('{"a":1}');
    const args = ['runs', 'submit', '--project', 'proj_1', '--plan', `plan_${'a'.repeat(24)}`, '--digest', 'f'.repeat(64)];
    expect(buildRequest(parseArgs(args)).body.requestId).toBe(buildRequest(parseArgs(args)).body.requestId);
    expect(buildRequest(parseArgs(['runs', 'cancel', '--project', 'p', `run_${'b'.repeat(24)}`])))
      .toEqual({ method: 'POST', path: `/projects/p/runs/run_${'b'.repeat(24)}/cancel`, body: {} });
    expect(buildRequest(parseArgs(['runs', 'list', '--project', 'p', '--mine', '--limit', '5'])).path).toBe('/projects/p/runs?scope=mine&limit=5');
    expect(buildRequest(parseArgs(['targets', 'list', '--project', 'p'])).path).toBe('/projects/p/targets');
    expect(() => buildRequest(parseArgs(['runs', 'status', '--project', 'p', '../x']))).toThrow(/run id/);
  });

  it('reaches results, notebook notes and reports without hand-built HTTP', () => {
    const runId = `run_${'c'.repeat(24)}`;
    const reportId = `rep_${'d'.repeat(24)}`;
    expect(buildRequest(parseArgs(['runs', 'inspect', '--project', 'p', runId])))
      .toEqual({ method: 'GET', path: `/projects/p/runs/${runId}/inspection` });
    expect(buildRequest(parseArgs(['runs', 'artifact', '--project', 'p', runId, 'art_ab12', '--table', 'markers', '--group', '3', '--limit', '20', '--out', 'u.png'])))
      .toEqual({ method: 'GET', path: `/projects/p/runs/${runId}/artifacts/art_ab12?limit=20&table=markers&group=3`, out: 'u.png' });
    expect(() => buildRequest(parseArgs(['runs', 'artifact', '--project', 'p', runId, 'art_1', '--format', 'gif']))).toThrow(/png, svg or pdf/);
    expect(buildRequest(parseArgs(['notebook', 'show', '--project', 'p', '--tab', 'cluster'])).path).toBe('/projects/p/notebook?tab=cluster');
    const note = buildRequest(parseArgs(['notebook', 'add', '--project', 'p', '--tab', 'qc', '--text', 'Kept 94%.']));
    expect(note).toMatchObject({ method: 'POST', path: '/projects/p/notebook/notes', body: { tab: 'qc', markdown: 'Kept 94%.' } });
    expect(note.body.requestId).toMatch(/^cli-[0-9a-f]{40}$/);
    expect(() => buildRequest(parseArgs(['notebook', 'add', '--project', 'p', '--tab', 'qc']))).toThrow(/--text or --file/);
    expect(buildRequest(parseArgs(['reports', 'show', '--project', 'p', reportId])).path).toBe(`/projects/p/reports/${reportId}`);
    const section = buildRequest(parseArgs(['reports', 'write', '--project', 'p', reportId, '--key', 'methods', '--heading', 'Methods', '--file', 'm.md']),
      { readFile: () => '| a | b |\n|---|---|' });
    expect(section).toMatchObject({ method: 'POST', path: `/projects/p/reports/${reportId}/sections`,
      body: { key: 'methods', heading: 'Methods', body: '| a | b |\n|---|---|' } });
  });

  it('prints a brief plan with the submit command, and saves figures to a file', async () => {
    const plan = { schema: 's', id: `plan_${'e'.repeat(24)}`, digest: 'f'.repeat(64), plan: { study: { id: 'study_1' }, choices: { clusterResolution: 0.8 }, runtime: { packages: new Array(200).fill({}) } } };
    const brief = briefPlan(plan, 'proj_1');
    expect(brief).toMatchObject({ planId: plan.id, planDigest: plan.digest, studyId: 'study_1', choices: { clusterResolution: 0.8 } });
    expect(brief.next).toBe(`runs submit --project proj_1 --plan ${plan.id} --digest ${plan.digest}`);
    expect(JSON.stringify(brief)).not.toContain('packages');
    const written = [];
    const saved = saveFigure({ artifactId: 'art_1', format: 'png', imageBase64: Buffer.from('PNG').toString('base64') }, 'u.png', (file, bytes) => written.push([file, bytes.toString()]));
    expect(written).toEqual([['u.png', 'PNG']]);
    expect(saved).toEqual({ artifactId: 'art_1', format: 'png', savedTo: 'u.png', bytes: 3 });
    const stdout = sink();
    const code = await run(['plans', 'create', '--project', 'proj_1', '--study', 'study_1', '--dataset', 'ds_1', '--brief'], {
      env: { CAIRN_AGENT_TOKEN: TOKEN }, stdout, stderr: sink(),
      fetchImpl: async () => new Response(JSON.stringify(plan), { status: 201 }),
    });
    expect(code).toBe(EXIT.OK);
    expect(JSON.parse(stdout.text()).next).toContain('runs submit --project proj_1');
  });

  it('attaches figure runs and sandbox files to a report section', () => {
    const runId = `run_${'a'.repeat(24)}`;
    const sbr = `sbr_${'b'.repeat(24)}`;
    const reportId = `rep_${'c'.repeat(24)}`;
    expect(parseFigureOption(`${runId}=UMAP = 21 clusters`)).toEqual({ agentRunId: runId, caption: 'UMAP = 21 clusters' });
    expect(parseFigureOption(`${sbr}/plots/dot.png`)).toEqual({ sandboxRunId: sbr, file: 'plots/dot.png' });
    expect(() => parseFigureOption('umap.png')).toThrow(/--figure takes/);
    const section = buildRequest(parseArgs(['reports', 'write', '--project', 'p', reportId, '--key', 'figs', '--heading', 'Figures',
      '--text', 'See below.', '--figure', `${runId}=UMAP`, '--figure', `${sbr}/dot.png`]));
    expect(section.body.figures).toEqual([{ agentRunId: runId, caption: 'UMAP' }, { sandboxRunId: sbr, file: 'dot.png' }]);
  });

  it('waits out a rate limit and retries', async () => {
    let calls = 0;
    const waits = [];
    const stdout = sink();
    const code = await run(['context'], {
      env: { CAIRN_AGENT_TOKEN: TOKEN }, stdout, stderr: sink(), sleepImpl: async (ms) => { waits.push(ms); },
      fetchImpl: async () => (++calls === 1
        ? new Response(JSON.stringify({ code: 'RATE_LIMITED' }), { status: 429, headers: { 'Retry-After': '7' } })
        : new Response(JSON.stringify({ schema: 'ok' }), { status: 200 })),
    });
    expect(code).toBe(EXIT.OK);
    expect(calls).toBe(2);
    expect(waits).toEqual([7000]);
  });

  it('reads every page of a table with --all', async () => {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(String(url));
      const offset = Number(new URL(String(url)).searchParams.get('offset') || 0);
      const rows = offset === 0 ? [[1], [2]] : [[3]];
      return new Response(JSON.stringify({ artifactId: 'art_1', table: 'expression', columns: ['x'], rows,
        offset, limit: 2, totalRows: 3, hasMore: offset === 0 }), { status: 200 });
    };
    const stdout = sink();
    const code = await run(['runs', 'artifact', '--project', 'proj_1', `run_${'a'.repeat(24)}`, 'art_1', '--table', 'expression', '--all', '--limit', '2'], {
      env: { CAIRN_AGENT_TOKEN: TOKEN, CAIRN_URL: 'http://127.0.0.1:9' }, stdout, stderr: sink(), fetchImpl,
    });
    expect(code).toBe(EXIT.OK);
    const out = JSON.parse(stdout.text());
    expect(out.rows).toEqual([[1], [2], [3]]);
    expect(out).toMatchObject({ returnedRows: 3, complete: true, totalRows: 3 });
    expect(urls[1]).toContain('offset=2');
    expect(() => buildRequest(parseArgs(['runs', 'artifact', '--project', 'p', `run_${'a'.repeat(24)}`, 'art_1', '--all', '--format', 'png'])))
      .toThrow(/--all reads tables/);
  });

  it('says on stderr when a run failed', async () => {
    const stderr = sink();
    const fetchImpl = async () => new Response(JSON.stringify({ state: 'failed',
      failure: { code: 'EXPLORATION_TABLE_TOO_LARGE', message: 'Request fewer genes.' }, run: {} }), { status: 200 });
    await run(['runs', 'status', '--project', 'proj_1', `run_${'a'.repeat(24)}`], {
      env: { CAIRN_AGENT_TOKEN: TOKEN, CAIRN_URL: 'http://127.0.0.1:9' }, stdout: sink(), stderr, fetchImpl,
    });
    expect(stderr.text()).toContain('run failed: EXPLORATION_TABLE_TOO_LARGE: Request fewer genes.');
  });
});
