/* B1 (kit 1.0.64 review): the request's server span is the active span for everything the
   request runs, so a route's queries and an action's span are its descendants, and an action's
   failure is stored with that trace's id and spans. Real server, real error store, every
   database the environment provides. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defineAction } from '../actions/define.ts';
import { actionRoutes } from '../actions/http.ts';
import { createActionRegistry } from '../actions/registry.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import { tracedDb } from '../db/traced.ts';
import { ERROR_MIGRATIONS } from '../errors/migrations.ts';
import { createErrorStore } from '../errors/store.ts';
import { silentLogger } from '../log/logger.ts';
import { memorySink, recentTraces } from '../trace/sinks.ts';
import { createTracer } from '../trace/tracer.ts';
import { sendJson } from './json.ts';
import { createApiServer } from './server.ts';
import type { Principal } from './types.ts';

const user: Principal = { id: 'u1', name: 'A', email: 'a@example.test', role: 'viewer' };
const crash = defineAction({
  name: 'crash',
  title: 'Crash',
  description: 'Throws.',
  effect: 'read',
  role: 'viewer',
  http: { method: 'GET', path: '/api/crash' },
  input: { type: 'object' },
  run: async () => {
    throw new TypeError('hidden detail');
  },
});
const registry = createActionRegistry([crash], { roleRank: { viewer: 0 } });

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`trace chain on ${target.driver}`, () => {
    let t: TestDb;
    let server: Server | undefined;
    beforeAll(async () => {
      t = await openTestDb(target, {
        migrations: [{ namespace: 'errors', migrations: ERROR_MIGRATIONS }],
      });
    });
    afterAll(() => t.close());
    afterEach(async () => {
      server?.closeAllConnections();
      await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
      server = undefined;
      await t.db.execute('DELETE FROM error_alerts');
      await t.db.execute('DELETE FROM error_groups');
    });

    async function start() {
      const sink = memorySink();
      const recent = recentTraces();
      const tracer = createTracer({ service: { name: 'test' }, sinks: [sink, recent] });
      const db = tracedDb(t.db, tracer);
      const errors = createErrorStore({ db: t.db, root: '/srv/app' });
      const made = createApiServer({
        routes: [
          {
            method: 'GET',
            path: '/api/things',
            auth: 'public',
            handler: async (ctx) => {
              await db.query('SELECT 1 AS one FROM error_groups');
              sendJson(ctx.res, 200, { ok: true });
            },
          },
          ...actionRoutes(registry, { ip: () => '127.0.0.1', tracer, errors, recent }),
        ],
        settings: { allowedOrigins: [], publicHosts: [] },
        authenticate: async () => user,
        log: silentLogger,
        observe: { tracer, errors, recent },
      });
      server = made;
      await new Promise<void>((r) => made.listen(0, '127.0.0.1', () => r()));
      return { sink, errors, base: `http://127.0.0.1:${(made.address() as AddressInfo).port}` };
    }

    it('a route handler query is a child of the server span, in one trace', async () => {
      const { sink, base } = await start();
      expect((await fetch(`${base}/api/things`)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 30));
      const root = sink.spans.find((s) => s.kind === 'server');
      const query = sink.spans.find((s) => s.kind === 'client');
      expect(root).toBeDefined();
      expect(query).toBeDefined();
      expect(query!.traceId).toBe(root!.traceId);
      expect(query!.parentSpanId).toBe(root!.spanId);
      expect(sink.spans.filter((s) => s.parentSpanId === null)).toHaveLength(1);
    });

    it('an action error: spans chain to the server span; the group keeps the trace id and the spans', async () => {
      const { sink, errors, base } = await start();
      expect((await fetch(`${base}/api/crash`)).status).toBe(500);
      await errors.drain();
      const root = sink.spans.find((s) => s.kind === 'server')!;
      const action = sink.spans.find((s) => s.name === 'action crash')!;
      expect(action.parentSpanId).toBe(root.spanId);
      expect(action.traceId).toBe(root.traceId);
      expect(sink.spans.filter((s) => s.parentSpanId === null)).toHaveLength(1);

      const [group] = await errors.list();
      expect(group?.source).toBe('action');
      expect(group?.lastTraceId).toBe(root.traceId);
      const detail = await errors.get(group!.fingerprint);
      expect(detail?.sample.map((s) => s.name)).toContain('action crash');
      expect(detail?.sample.every((s) => s.traceId === root.traceId)).toBe(true);
    });
  });
}
