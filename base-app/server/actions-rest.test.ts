/* The page's REST routes are the `http` bindings of actions: what that adds beyond the
   per-area tests (which still check each route's behaviour end to end). */

import { readFileSync } from 'node:fs';
import { assertAgentComplete } from '@glassyard/server/actions';
import { assertRouteInputs } from '@glassyard/server/http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_EXEMPT_ROUTES, VERCEL_FRONT_ROUTES } from './routes/exempt.ts';
import { createRoutes } from './routes/index.ts';
import { assistantRegistry } from './services/actions/define.ts';
import { ORIGIN, startTestApp, type TestApp, VIEWER_EMAIL, VIEWER_PASSWORD } from './testing.ts';

let app: TestApp;
let viewer = '';

beforeAll(async () => {
  app = await startTestApp();
  viewer = await app.signIn(VIEWER_EMAIL, VIEWER_PASSWORD);
});
afterAll(() => app.close());

// biome-ignore lint/suspicious/noExplicitAny: response JSON is inspected loosely in tests
type Json = any; // oxlint-disable-line typescript/no-explicit-any
const req = (method: string, path: string, cookie: string, body?: unknown) =>
  fetch(`${app.base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const json = async (r: Response | Promise<Response>): Promise<Json> => (await r).json();

describe('action-backed routes', () => {
  it('marks what an agent must never run', () => {
    const bySensitive = (name: string) =>
      app.services.actions.all.find((a) => a.name === name)?.sensitive;
    for (const name of [
      'list_sessions',
      'revoke_session',
      'revoke_other_sessions',
      'change_password',
      'get_email',
      'update_settings',
      'broadcast_notification',
      'invite_user',
      'update_user',
      'resend_invite',
    ]) {
      expect([name, bySensitive(name)]).toEqual([name, true]);
    }
    expect(app.services.actions.all.find((a) => a.name === 'change_password')?.redact).toEqual([
      'currentPassword',
      'newPassword',
    ]);
  });

  it('keeps the same URL and answer shape through the action', async () => {
    const res = await req('GET', '/api/notifications/unread-count', viewer);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, unreadCount: expect.any(Number) });
  });

  it('tells the page which session is its own (the cookie reaches the action)', async () => {
    const { sessions } = await json(req('GET', '/api/account/sessions', viewer));
    expect(sessions.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
  });

  it('offers the assistant neither a sensitive action without an approval card nor a page-only one', () => {
    const user = { id: 'u', name: 'A', email: 'a@example.test', role: 'admin' as const };
    const assistant = assistantRegistry(app.services.actions);
    const names = assistant.list(user).map((a) => a.name);
    expect(names).toContain('invite_user'); // sensitive, but the person approves it
    for (const hidden of ['list_sessions', 'change_password', 'get_email', 'list_conversations']) {
      expect(names).not.toContain(hidden);
      expect(() => assistant.find(user, hidden)).toThrow(/no action/);
      expect(app.services.actions.list(user).map((a) => a.name)).toContain(hidden);
    }
  });

  it('never offers the assistant a write without an approval card, or anything sensitive', () => {
    const user = { id: 'u', name: 'A', email: 'a@example.test', role: 'admin' as const };
    const offeredActions = assistantRegistry(app.services.actions).list(user);
    const silentWrites = offeredActions
      .filter((a) => a.effect === 'write' && !a.confirm)
      .map((a) => a.name);
    expect(silentWrites).toEqual(['save_view']);
    const sensitive = offeredActions
      .filter((a) => a.sensitive)
      .map((a) => a.name)
      .sort();
    expect(sensitive).toEqual(['invite_user', 'update_user']);
    for (const hidden of ['update_profile', 'update_notification_preferences', 'update_settings']) {
      expect(offeredActions.map((a) => a.name)).not.toContain(hidden);
    }
  });

  it('has no route twice', () => {
    const routes = createRoutes(app.services, { cookieSecure: false });
    const keys = routes.map((r) => `${r.method} ${r.path.replace(/:\w+/g, ':')}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('declares what every mutating route does with its body', () => {
    // the full table, with the optional parts on: the app's own routes, the sign-in flows, the
    // agent door's OAuth and MCP routes, and every action's REST binding
    expect(() =>
      assertRouteInputs(
        createRoutes(app.services, { cookieSecure: false, demo: true, devThrow: true }),
      ),
    ).not.toThrow();
  });

  it('is agent-complete: every route is an action or exempt with a reason, none grandfathered', () => {
    // the one route behind an option (the dev throw) is in the table, with every option on
    const routes = [
      ...createRoutes(app.services, { cookieSecure: false, demo: true, devThrow: true }),
      ...VERCEL_FRONT_ROUTES,
    ];
    expect(() =>
      assertAgentComplete(
        routes,
        app.services.actions,
        [...AGENT_EXEMPT_ROUTES, ...VERCEL_FRONT_ROUTES],
        // every exemption has a kind, `covered` names offered actions, and a route bound to an
        // action no agent is offered is exempt with a reason
        { strict: true },
      ),
    ).not.toThrow();
  });

  it('knows every path the Vercel function answers before the route table', () => {
    const source = readFileSync(new URL('../api/index.ts', import.meta.url), 'utf8');
    const answered = [...source.matchAll(/path === '([^']+)'/g)].map((m) => m[1] ?? '');
    expect(answered.length).toBeGreaterThan(0);
    const table = new Set(createRoutes(app.services, { cookieSecure: false }).map((r) => r.path));
    const front = new Set(VERCEL_FRONT_ROUTES.map((r) => r.path));
    for (const p of answered)
      expect({ p, known: table.has(p) || front.has(p) }).toEqual({ p, known: true });
  });
});
