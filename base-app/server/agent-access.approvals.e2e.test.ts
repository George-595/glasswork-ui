/* Approval links, end to end through the real app (docs/AGENT-ACCESS.md): an agent asks to run an
   action that asks first (`confirm`), the person sees what is asked and decides on the page, and
   an approved call runs once. Its own app, so the other agent-access tests' people and audit stay
   as they are. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { is, type Json, startAgentRig } from './testing-agent.ts';

const rig = await startAgentRig();
const { app, viewer, admin, pageJson, setAgents, rpc, call, connect } = rig;
afterAll(rig.close);

describe('an action that asks first, through the approval link', () => {
  const CHART = {
    title: 'Revenue by category',
    chart: 'bar',
    query: { dataset: 'transactions', groupBy: 'category', metric: 'total' },
  };
  let a: Awaited<ReturnType<typeof connect>>;
  const save = async (title: string) =>
    (
      await pageJson('POST', '/api/actions/save_view', viewer, {
        input: { title, tool: 'show_chart', spec: CHART },
      })
    ).body.result.id as string;
  const views = async () =>
    ((await pageJson('GET', '/api/views', viewer)).body.views as Json[]).map((v) => v.id as string);
  const waiting = async (cookie = viewer) =>
    (await pageJson('GET', '/api/agent-access/approvals', cookie)).body.approvals as Json[];
  const asked = (r: Json) => {
    expect(r.json.result.isError).toBe(true);
    const text = r.json.result.content[0].text as string;
    const m =
      /^Needs your OK in the app: (\S+)#approval-(\S+)\. Call again after approving\.$/.exec(text);
    if (m === null) throw new Error(`not an approval link: ${text}`);
    expect(m?.[1]).toBe(app.services.agentAccess.approvalUrl);
    return m?.[2] ?? '';
  };
  const decide = (id: string, decision: 'approve' | 'deny', cookie = viewer) =>
    pageJson('POST', `/api/agent-access/approvals/${id}/decision`, cookie, { decision });

  beforeAll(async () => {
    is((await setAgents(true)).status, 200);
    a = await connect(viewer, 'Approvals laptop');
  });

  it('needs the grant first, like any write, then asks the person', async () => {
    const id = await save('first');
    const tools = (await rpc(a.access, 'tools/list')).json.result.tools as Json[];
    expect(tools.find((t) => t.name === 'delete_view')?.description).toMatch(/Not allowed yet/);
    const refused = await call(a.access, 'delete_view', { id });
    expect(refused.json.result.content[0].text).toMatch(/Not allowed yet/);
    expect(await waiting()).toEqual([]);
    const base = `/api/agent-access/connections/${a.connection}/grants`;
    is((await pageJson('PUT', `${base}/delete_view`, viewer, {})).status, 200);
    expect(await views()).toContain(id);
  });

  it('shows the person the title and the input, runs once once approved, and asks again after', async () => {
    const id = await save('to remove');
    const approval = asked(await call(a.access, 'delete_view', { id }));
    // the same call again is the same question
    expect(asked(await call(a.access, 'delete_view', { id }))).toBe(approval);

    const list = await waiting();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: approval,
      connectionId: a.connection,
      connectionLabel: 'Approvals laptop',
      action: 'delete_view',
      title: 'Remove a saved view',
      summary: JSON.stringify({ id }),
    });
    // nothing but what the page needs: no digest, no token
    expect(Object.keys(list[0] as object).sort()).toEqual([
      'action',
      'connectionId',
      'connectionLabel',
      'createdAt',
      'expiresAt',
      'id',
      'summary',
      'title',
    ]);
    // nobody else sees it or decides it
    expect(await waiting(admin)).toEqual([]);
    expect((await decide(approval, 'approve', admin)).status).toBe(404);
    expect(await views()).toContain(id);

    expect((await decide(approval, 'approve')).status).toBe(200);
    // decided: no longer waiting, and not decidable twice
    expect(await waiting()).toEqual([]);
    expect((await decide(approval, 'deny')).status).toBe(404);

    const ran = await call(a.access, 'delete_view', { id });
    expect(ran.json.result.isError).toBe(false);
    expect(await views()).not.toContain(id);
    // a third call asks again: the approval was for one call
    const again = await call(a.access, 'delete_view', { id });
    expect(asked(again)).not.toBe(approval);
    expect((await call(a.access, 'delete_view', { id })).json.result.isError).toBe(true);
    await decide(asked(again), 'deny');
  });

  it('asks again for a different input, and a denied request never runs', async () => {
    const one = await save('one');
    const two = await save('two');
    const first = asked(await call(a.access, 'delete_view', { id: one }));
    expect((await decide(first, 'approve')).status).toBe(200);
    // the approval was for `one`: `two` is a new question
    const second = asked(await call(a.access, 'delete_view', { id: two }));
    expect(second).not.toBe(first);
    expect(await views()).toContain(two);
    expect((await decide(second, 'deny')).status).toBe(200);
    expect(asked(await call(a.access, 'delete_view', { id: two }))).not.toBe(second);
    expect(await views()).toContain(two);
    // `one` is still approved and runs
    expect((await call(a.access, 'delete_view', { id: one })).json.result.isError).toBe(false);
    expect(await views()).not.toContain(one);
    for (const p of await waiting()) await decide(p.id, 'deny');
  });

  it('lapses after 24 hours: a stale yes runs nothing and a stale request cannot be decided', async () => {
    const id = await save('lapses');
    const approval = asked(await call(a.access, 'delete_view', { id }));
    expect((await decide(approval, 'approve')).status).toBe(200);
    await app.db.execute('UPDATE agent_approvals SET expires_at = ? WHERE id = ?', [
      new Date(Date.now() - 1000),
      approval,
    ]);
    const next = asked(await call(a.access, 'delete_view', { id }));
    expect(next).not.toBe(approval);
    expect(await views()).toContain(id);
    await app.db.execute('UPDATE agent_approvals SET expires_at = ? WHERE id = ?', [
      new Date(Date.now() - 1000),
      next,
    ]);
    expect(await waiting()).toEqual([]);
    expect((await decide(next, 'approve')).status).toBe(404);
  });

  it('does not offer a sensitive action through an approval, and records the asks in the audit', async () => {
    const tools = ((await rpc(a.access, 'tools/list')).json.result.tools as Json[]).map(
      (t) => t.name,
    );
    for (const never of ['revoke_other_sessions', 'invite_user', 'change_password']) {
      expect(tools).not.toContain(never);
    }
    const rows = (await pageJson('GET', '/api/agent-access/audit', viewer)).body.entries as Json[];
    expect(rows.some((r) => r.action === 'delete_view' && r.code === 'needs_approval')).toBe(true);
    expect(rows.some((r) => r.action === 'delete_view' && r.outcome === 'ok')).toBe(true);
  });

  it('is switched off with agent access: the page cannot decide, the door answers nothing', async () => {
    is((await setAgents(false)).status, 200);
    expect((await decide('x', 'approve')).status).toBe(503);
    expect((await call(a.access, 'delete_view', { id: 'x' })).status).toBe(404);
    is((await setAgents(true)).status, 200);
  });
});
