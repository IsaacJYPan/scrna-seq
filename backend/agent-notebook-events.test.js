import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const config = require('./config');
const db = require('./pgDatabase');
const { createAgentNotebookEvents } = require('./agentNotebook/events');

const CONFIGURED = config.hasPostgresConnection();

describe.skipIf(!CONFIGURED)('agent notebook events', () => {
  let events;
  beforeAll(async () => { await db.initSchema(); });
  afterAll(() => events?.close());

  it('has a change trigger on every table the notebook shows', async () => {
    const { rows } = await db.query(
      `SELECT c.relname AS table_name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND t.tgname LIKE 'agent_notebook_%'`,
    );
    expect(new Set(rows.map((row) => row.table_name))).toEqual(new Set([
      'agent_notebook_notes', 'agent_runs', 'agent_sandbox_runs', 'result_acceptances', 'jobs', 'agent_ledger_entries',
    ]));
  });

  it('shares one listener and delivers a change only to viewers of that project', async () => {
    events = createAgentNotebookEvents();
    const seen = [];
    const other = [];
    const first = events.subscribe('proj_a', (owner) => seen.push(owner ?? null), () => {});
    const second = events.subscribe('proj_b', (owner) => other.push(owner ?? null), () => {});
    await first.ready;
    await second.ready;
    await db.query(`SELECT pg_notify('cairn_agent_notebook', $1)`, [JSON.stringify({ projectId: 'proj_a', sandboxOwner: '7' })]);
    await expect.poll(() => seen).toEqual(['7']);
    expect(other).toEqual([]);
    first.unsubscribe();
    second.unsubscribe();
  });
});
