/* One crash, one capture: an action captured as 'action' is not captured again as 'http' by the
   router (WT1 acceptance; the double-capture fix). */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { defineAction } from '../actions/define.ts';
import { actionRoutes } from '../actions/http.ts';
import { createActionRegistry } from '../actions/registry.ts';
import { markCaptured, wasCaptured } from '../errors/captured.ts';
import type { CapturedError } from '../errors/types.ts';
import { silentLogger } from '../log/logger.ts';
import { memorySink, recentTraces } from '../trace/sinks.ts';
import { createTracer } from '../trace/tracer.ts';
import { createApiServer } from './server.ts';
import type { Route } from './types.ts';

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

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

async function boot(captured: CapturedError[], pass: boolean) {
  const sink = memorySink();
  const recent = recentTraces();
  const tracer = createTracer({ service: { name: 't' }, sinks: [sink, recent] });
  const errors = { capture: (e: CapturedError) => void captured.push(e) };
  const registry = createActionRegistry([crash], { roleRank: { viewer: 0 } });
  const routes: Route[] = actionRoutes(registry, {
    ip: () => '127.0.0.1',
    auth: 'public',
    tracer,
    ...(pass ? { errors } : {}),
  });
  const made = createApiServer({
    settings: { allowedOrigins: [], publicHosts: [] },
    authenticate: async () => ({ id: 'u', name: 'A', email: 'a@example.test', role: 'viewer' }),
    log: silentLogger,
    routes,
    observe: { tracer, errors, recent },
  });
  server = made;
  return new Promise<string>((r) =>
    made.listen(0, '127.0.0.1', () =>
      r(`http://127.0.0.1:${(made.address() as AddressInfo).port}`),
    ),
  );
}
const settle = () => new Promise((r) => setTimeout(r, 30));

describe('double capture', () => {
  it('a crashing action is captured once, as an action', async () => {
    const captured: CapturedError[] = [];
    const base = await boot(captured, true);
    const res = await fetch(`${base}/api/crash`);
    expect(res.status).toBe(500);
    await settle();
    expect(captured.map((c) => [c.source, c.location])).toEqual([['action', 'crash']]);
  });
  it('without errors on the action route the router captures it (as http)', async () => {
    const captured: CapturedError[] = [];
    const base = await boot(captured, false);
    await fetch(`${base}/api/crash`);
    await settle();
    expect(captured.map((c) => c.source)).toEqual(['http']);
  });
  it('markCaptured is safe for any value', () => {
    const e = new Error('x');
    expect(wasCaptured(e)).toBe(false);
    markCaptured(e);
    expect(wasCaptured(e)).toBe(true);
    markCaptured('a string');
    markCaptured(undefined);
    expect(wasCaptured('a string')).toBe(false);
  });
});
