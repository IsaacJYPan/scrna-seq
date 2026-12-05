import { describe, it, expect } from 'vitest';
import { PassThrough } from 'node:stream';
import { createMcpServer, serveStdio, TOOLS, MCP_INSTRUCTIONS, NOTEBOOK_TABS } from './cairn-mcp.mjs';
import { AGENT_NOTEBOOK_TAB_IDS } from '../shared/agentNotebookTabs.mjs';

const TOKEN = `tro_agent_${'A'.repeat(43)}`;
const ENV = { CAIRN_AGENT_TOKEN: TOKEN, CAIRN_URL: 'http://127.0.0.1:9' };

function recordingFetch(status = 200, body = { schema: 'x', ok: true }) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

describe('cairn MCP server', () => {
  it('initializes and lists tools without credentials in any schema', async () => {
    const server = createMcpServer({ env: ENV });
    const init = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    expect(init.result).toMatchObject({ protocolVersion: '2025-03-26', serverInfo: { name: 'cairn' }, capabilities: { tools: {} } });
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    const list = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = list.result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['get_context', 'list_studies', 'create_plan', 'submit_run', 'get_run_results']));
    expect(JSON.stringify(list.result.tools)).not.toMatch(/token/i);
    expect(TOOLS.find((t) => t.name === 'submit_run').annotations.readOnlyHint).toBe(false);
    expect((await server.handle({ jsonrpc: '2.0', id: 3, method: 'shell/exec' })).error.code).toBe(-32601);
  });

  it('serves the analysis guide locally, without a credential or a request', async () => {
    const { calls, fetchImpl } = recordingFetch();
    const server = createMcpServer({ env: {}, fetchImpl });
    const reply = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_analysis_guide' } });
    expect(reply.result.isError).toBeUndefined();
    const text = reply.result.content[0].text;
    expect(text).toMatch(/^# Analysing a dataset in Cairn/);
    expect(text).not.toMatch(/^---/);
    expect(text).toMatch(/Sub-cluster everything you label/);
    expect(calls).toHaveLength(0);
    expect(MCP_INSTRUCTIONS).toMatch(/get_analysis_guide/);
  });

  it('maps a tool call to one automation request with the bearer credential', async () => {
    const { calls, fetchImpl } = recordingFetch();
    const server = createMcpServer({ env: ENV, fetchImpl });
    const reply = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'create_plan', arguments: { projectId: 'proj_1', studyId: `study_${'a'.repeat(24)}`, datasetId: 'ds_1', choices: { clusterResolution: 0.8 } },
    } });
    expect(reply.result.isError).toBeUndefined();
    expect(JSON.parse(reply.result.content[0].text)).toEqual({ schema: 'x', ok: true });
    expect(calls[0].url).toBe('http://127.0.0.1:9/api/automation/v1/projects/proj_1/plans');
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(calls[0].init.body)).toEqual({ studyId: `study_${'a'.repeat(24)}`, datasetId: 'ds_1', choices: { clusterResolution: 0.8 } });
  });

  it('derives a stable request id so a repeated submit replays', async () => {
    const { calls, fetchImpl } = recordingFetch(201);
    const server = createMcpServer({ env: ENV, fetchImpl });
    const args = { projectId: 'proj_1', planId: `plan_${'b'.repeat(24)}`, planDigest: 'c'.repeat(64) };
    await server.callTool('submit_run', args);
    await server.callTool('submit_run', args);
    const [a, b] = calls.map((c) => JSON.parse(c.init.body).requestId);
    expect(a).toBe(b);
  });

  it('rejects bad ids, unknown arguments, and missing credentials before any request', async () => {
    const { calls, fetchImpl } = recordingFetch();
    const server = createMcpServer({ env: ENV, fetchImpl });
    expect((await server.callTool('get_project', { projectId: '../admin' })).result.isError).toBe(true);
    expect((await server.callTool('get_context', { token: 'x' })).result.content[0].text).toMatch(/Unknown argument/);
    expect((await server.callTool('nope', {})).error.code).toBe(-32602);
    const noToken = createMcpServer({ env: { CAIRN_URL: ENV.CAIRN_URL }, fetchImpl });
    expect((await noToken.callTool('get_context', {})).result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('steers agents to verified code before their own R, and requires a reason for their own R', async () => {
    const init = await createMcpServer({ env: ENV, fetchImpl: recordingFetch().fetchImpl })
      .handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    expect(init.result.instructions).toBe(MCP_INSTRUCTIONS);
    expect(MCP_INSTRUCTIONS).toMatch(/Prefer verified code. Call list_verified_code before any analysis/);
    expect(MCP_INSTRUCTIONS.indexOf('list_verified_code')).toBeLessThan(MCP_INSTRUCTIONS.indexOf('run_r_script'));
    expect(MCP_INSTRUCTIONS).toMatch(/flagged as AI-written/);

    const rScript = TOOLS.find((t) => t.name === 'run_r_script');
    expect(rScript.description).toMatch(/^Last resort/);
    expect(rScript.inputSchema.required).toContain('reason');

    const { calls, fetchImpl } = recordingFetch(200, { schema: 'x', entries: [] });
    const server = createMcpServer({ env: ENV, fetchImpl });
    await server.callTool('list_verified_code', { projectId: 'proj_1' });
    expect(calls[0].url).toBe('http://127.0.0.1:9/api/automation/v1/projects/proj_1/verified-code?detail=brief');
    const missing = await server.callTool('run_r_script', { projectId: 'proj_1', sandboxId: `sbx_${'a'.repeat(24)}`, title: 't', script: 'print(1)' });
    expect(missing.result.isError).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('runs an R script in a sandbox with a stable request id and returns figures as images', async () => {
    const { calls, fetchImpl } = recordingFetch(201, { schema: 'x', run: { id: 'sbr_1' } });
    const server = createMcpServer({ env: ENV, fetchImpl });
    const args = { projectId: 'proj_1', sandboxId: `sbx_${'a'.repeat(24)}`, title: 'Markers', script: 'print(1)',
      reason: 'No verified entry plots per-donor marker dot plots; checked seurat-markers and gene-figures.', tab: 'deg' };
    await server.callTool('run_r_script', args);
    await server.callTool('run_r_script', args);
    expect(calls[0].url).toBe(`http://127.0.0.1:9/api/automation/v1/projects/proj_1/sandboxes/sbx_${'a'.repeat(24)}/runs`);
    const [a, b] = calls.map((c) => JSON.parse(c.init.body));
    expect(a).toEqual({ title: 'Markers', script: 'print(1)', reason: args.reason, tab: 'deg', requestId: expect.any(String) });
    expect(a.requestId).toBe(b.requestId);
    expect(TOOLS.find((t) => t.name === 'run_r_script').annotations.readOnlyHint).toBe(false);

    const image = createMcpServer({ env: ENV, fetchImpl: recordingFetch(200, {
      kind: 'image', mimeType: 'image/png', name: 'umap.png', sizeBytes: 3, base64: 'AAAA' }).fetchImpl });
    const shown = await image.callTool('read_sandbox_file', { projectId: 'proj_1', runId: `sbr_${'b'.repeat(24)}`, file: 'umap.png' });
    expect(shown.result.content[0]).toEqual({ type: 'image', data: 'AAAA', mimeType: 'image/png' });
    const text = createMcpServer({ env: ENV, fetchImpl: recordingFetch(200, { kind: 'text', text: 'gene,p\n' }).fetchImpl });
    expect((await text.callTool('read_sandbox_file', { projectId: 'proj_1', runId: `sbr_${'b'.repeat(24)}`, file: 'm.csv' }))
      .result.content).toEqual([{ type: 'text', text: 'gene,p\n' }]);
    expect((await server.callTool('read_sandbox_file', { projectId: 'proj_1', runId: `sbr_${'b'.repeat(24)}`, file: '../x' }))
      .result.isError).toBe(true);
  });

  it('files agent work under analysis tabs and adds notebook notes', async () => {
    expect(NOTEBOOK_TABS).toEqual([...AGENT_NOTEBOOK_TAB_IDS]);
    expect(MCP_INSTRUCTIONS).toMatch(/add_notebook_note/);
    expect(TOOLS.find((t) => t.name === 'run_r_script').inputSchema.required).toContain('tab');

    const { calls, fetchImpl } = recordingFetch(201, { schema: 'x', note: { id: 'nbn_1' } });
    const server = createMcpServer({ env: ENV, fetchImpl });
    const noTab = await server.callTool('run_r_script', { projectId: 'proj_1', sandboxId: `sbx_${'a'.repeat(24)}`, title: 't',
      script: 'print(1)', reason: 'No verified entry covers per-donor dot plots here.', tab: 'markers' });
    expect(noTab.result.isError).toBe(true);
    expect(calls).toHaveLength(0);

    const note = { projectId: 'proj_1', tab: 'cluster', markdown: 'Next: name clusters from the markers in the DEG step.' };
    await server.callTool('add_notebook_note', note);
    await server.callTool('add_notebook_note', note);
    expect(calls[0].url).toBe('http://127.0.0.1:9/api/automation/v1/projects/proj_1/notebook/notes');
    const [a, b] = calls.map((c) => JSON.parse(c.init.body));
    expect(a).toEqual({ tab: 'cluster', markdown: note.markdown, requestId: expect.any(String) });
    expect(a.requestId).toBe(b.requestId);
    expect((await server.callTool('add_notebook_note', { ...note, tab: 'nope' })).result.isError).toBe(true);

    await server.callTool('get_notebook', { projectId: 'proj_1', tab: 'deg' });
    expect(calls.at(-1).url).toBe('http://127.0.0.1:9/api/automation/v1/projects/proj_1/notebook?tab=deg&detail=brief');
    await server.callTool('get_notebook', { projectId: 'proj_1' });
    expect(calls.at(-1).url).toBe('http://127.0.0.1:9/api/automation/v1/projects/proj_1/notebook?detail=brief');
    await server.callTool('get_notebook', { projectId: 'proj_1', detail: 'full', limit: 20 });
    expect(calls.at(-1).url).toBe('http://127.0.0.1:9/api/automation/v1/projects/proj_1/notebook?detail=full&limit=20');
    expect((await server.callTool('get_notebook', { projectId: 'proj_1', limit: 0 })).result.isError).toBe(true);
  });

  it('scopes the ledger audit to this session unless asked for all, and filters runs by analysis', async () => {
    const { calls, fetchImpl } = recordingFetch(200);
    const server = createMcpServer({ env: ENV, fetchImpl });
    await server.callTool('get_ledger_audit', { projectId: 'proj_1' });
    expect(calls.at(-1).url).toMatch(/\/ledger\/audit\?since=\d{4}-\d{2}-\d{2}T/);
    await server.callTool('get_ledger_audit', { projectId: 'proj_1', allSessions: true });
    expect(calls.at(-1).url).toMatch(/\/ledger\/audit$/);
    await server.callTool('get_ledger_audit', { projectId: 'proj_1', reportId: 'rep_0123456789abcdef01234567' });
    expect(calls.at(-1).url).toContain('reportId=rep_');
    expect(calls.at(-1).url).not.toContain('since=');
    await server.callTool('list_runs', { projectId: 'proj_1', analysisObjectId: 'ao_0123456789abcdef01234567' });
    expect(calls.at(-1).url).toMatch(/\/runs\?analysisObjectId=ao_0123456789abcdef01234567$/);
    expect((await server.callTool('list_runs', { projectId: 'proj_1', analysisObjectId: 'x' })).result.isError).toBe(true);
  });

  it('writes report sections with figures', async () => {
    const { calls, fetchImpl } = recordingFetch(201);
    const server = createMcpServer({ env: ENV, fetchImpl });
    await server.callTool('write_report_section', {
      projectId: 'proj_1', reportId: `rep_${'c'.repeat(24)}`, key: 'results', heading: 'Results', body: 'Two clusters.',
      figures: [{ sandboxRunId: `sbr_${'d'.repeat(24)}`, file: 'umap.png', caption: 'UMAP' }],
    });
    expect(calls[0].url).toMatch(/\/reports\/rep_c{24}\/sections$/);
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ key: 'results', figures: [{ file: 'umap.png' }], requestId: expect.any(String) });
  });

  it('reports server refusals as tool errors', async () => {
    const { fetchImpl } = recordingFetch(429, { error: 'Over budget', code: 'BUDGET_EXCEEDED' });
    const out = await createMcpServer({ env: ENV, fetchImpl }).callTool('list_studies', { projectId: 'proj_1' });
    expect(out.result.isError).toBe(true);
    expect(JSON.parse(out.result.content[0].text).code).toBe('BUDGET_EXCEEDED');
  });

  it('speaks newline-delimited JSON-RPC on stdio', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks = [];
    output.on('data', (c) => chunks.push(String(c)));
    const done = serveStdio({ input, output, env: ENV, fetchImpl: recordingFetch().fetchImpl });
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\nnot json\n');
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_context' } })}\n`);
    input.end();
    await done;
    const replies = chunks.join('').trim().split('\n').map((l) => JSON.parse(l));
    expect(replies).toEqual(expect.arrayContaining([
      { jsonrpc: '2.0', id: 1, result: {} },
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      expect.objectContaining({ id: 2, result: expect.objectContaining({ content: expect.any(Array) }) }),
    ]));
  });

  it('returns standard figures as native MCP media with metadata separate', async () => {
    const args={projectId:'proj_1',runId:`run_${'a'.repeat(24)}`,artifactId:`art_${'b'.repeat(24)}`};
    const fetchImpl=recordingFetch(200,{artifactId:args.artifactId,mimeType:'image/png',imageBase64:'aGVsbG8=',provenance:{jobId:'job_1'}}).fetchImpl;
    const reply=await createMcpServer({env:ENV,fetchImpl}).callTool('preview_artifact',args);
    expect(reply.result.content).toContainEqual({type:'image',mimeType:'image/png',data:'aGVsbG8='});
    expect(JSON.parse(reply.result.content[0].text)).not.toHaveProperty('imageBase64');
    const vector=await createMcpServer({env:ENV,fetchImpl:recordingFetch(200,{artifactId:args.artifactId,mimeType:'application/pdf',blob:'aGVsbG8='}).fetchImpl}).callTool('preview_artifact',{...args,format:'pdf'});
    expect(vector.result.content[1].resource).toMatchObject({mimeType:'application/pdf',blob:'aGVsbG8='});
  });

  it('rejects code, paths and oversized inspection pages before sending a request', async () => {
    const {calls,fetchImpl}=recordingFetch();const server=createMcpServer({env:ENV,fetchImpl});
    const args={projectId:'proj_1',runId:`run_${'a'.repeat(24)}`,artifactId:`art_${'b'.repeat(24)}`};
    for(const extra of [{limit:2001},{sort:'a;b'},{offset:100001},{path:'/private'},{code:'system(1)'},{format:'html'}])expect((await server.callTool('preview_artifact',{...args,...extra})).result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('reaches remote folders only by relative path and refuses traversal before any request', async () => {
    const { calls, fetchImpl } = recordingFetch(200, { kind: 'text', text: 'a,b\n', root: 'raw', path: 'x.csv', offset: 0, truncated: false });
    const server = createMcpServer({ env: ENV, fetchImpl });
    const sandboxId = `sbx_${'a'.repeat(24)}`;
    for (const path of ['/etc/passwd', '../x', 'a/../../b', 'a/./b']) {
      const reply = await server.callTool('read_remote_file', { projectId: 'proj_1', sandboxId, root: 'raw', path });
      expect(reply.result.isError, path).toBe(true);
    }
    expect((await server.callTool('list_remote_files', { projectId: 'proj_1', sandboxId, root: '../etc' })).result.isError).toBe(true);
    expect(calls).toHaveLength(0);
    const read = await server.callTool('read_remote_file', { projectId: 'proj_1', sandboxId, root: 'raw', path: 'meta/x.csv' });
    expect(read.result.content[0].text).toBe('a,b\n');
    expect(calls[0].url).toBe(`http://127.0.0.1:9/api/automation/v1/projects/proj_1/sandboxes/${sandboxId}/remote/raw/file?path=meta%2Fx.csv`);
    await server.callTool('run_r_script', { projectId: 'proj_1', sandboxId, title: 'Load', script: 'x <- 1', tab: 'explore',
      reason: 'Checked the verified catalog for a matching workflow.',
      remoteInputs: [{ root: 'raw', path: 'filtered/matrix.h5' }] });
    expect(JSON.parse(calls[1].init.body).remoteInputs).toEqual([{ root: 'raw', path: 'filtered/matrix.h5' }]);
    expect((await server.callTool('run_r_script', { projectId: 'proj_1', sandboxId, title: 'Load', script: 'x <- 1', tab: 'explore',
      reason: 'Checked the verified catalog for a matching workflow.',
      remoteInputs: [{ root: 'raw', path: '/abs' }] })).result.isError).toBe(true);
  });

  it('shows saved figures as images and fetches their history', async () => {
    const figure = { figure: { id: 'fig_1', plotType: 'UMAP', image: { mimeType: 'image/png', base64: 'iVBORw0KGgo=' } } };
    const { calls, fetchImpl } = recordingFetch(200, figure);
    const server = createMcpServer({ env: ENV, fetchImpl });
    const viewed = await server.callTool('view_figure', { projectId: 'proj_1', figureId: 'fig_1' });
    expect(viewed.result.content[0]).toEqual({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
    expect(JSON.parse(viewed.result.content[1].text)).toEqual({ id: 'fig_1', plotType: 'UMAP' });
    await server.callTool('get_figure_history', { projectId: 'proj_1', figureIds: ['fig_1', 'fig_2'] });
    expect(calls[1]).toMatchObject({ url: 'http://127.0.0.1:9/api/automation/v1/projects/proj_1/figures/bundles' });
    expect(JSON.parse(calls[1].init.body)).toEqual({ figureIds: ['fig_1', 'fig_2'] });
    expect((await server.callTool('get_figure_history', { projectId: 'proj_1', figureIds: ['../x'] })).result.isError).toBe(true);
  });
});
