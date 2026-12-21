import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpError } from '../http/errors.ts';
import { createApiServer } from '../http/server.ts';
import type { Principal } from '../http/types.ts';
import { silentLogger } from '../log/logger.ts';
import { createTracer, memorySink } from '../trace/index.ts';
import { defineAction } from './define.ts';
import { dispatch } from './dispatch.ts';
import { actionRoutes } from './http.ts';
import { ActionError, createActionRegistry } from './registry.ts';

/* Spans of an action run (SPEC HK2): a name, a registered action, the outcome; never the input
   or the result. */

const user: Principal = { id: 'u1', name: 'A', email: 'a@example.test', role: 'editor' };
const ctx = { user, ip: '127.0.0.1', now: new Date(0), actor: { kind: 'person' as const } };
const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;

const rename = defineAction({
  name: 'rename_note',
  title: 'Rename',
  description: 'Renames.',
  effect: 'write',
  role: 'editor',
  http: { method: 'POST', path: '/api/notes/rename' },
  input: {
    type: 'object',
    properties: { title: { type: 'string', minLength: 1 } },
    required: ['title'],
  },
  run: async (_c, i) => ({ saved: i.title }),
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
    throw new Error('hidden detail secret@example.test');
  },
});
const refuse = defineAction({
  name: 'refuse',
  title: 'Refuse',
  description: 'Refuses.',
  effect: 'read',
  role: 'viewer',
  http: { method: 'GET', path: '/api/refuse' },
  input: { type: 'object' },
  run: async () => {
    throw new ActionError('invalid', 'nope', 'Not like that.');
  },
});
const registry = createActionRegistry([rename, crash, refuse], { roleRank });
const setup = () => {
  const sink = memorySink();
  return { sink, tracer: createTracer({ service: { name: 't' }, sinks: [sink] }) };
};

describe('dispatch spans', () => {
  it('a span with the name and the outcome, and the input in no span', async () => {
    const { sink, tracer } = setup();
    await dispatch({
      registry,
      action: rename,
      ctx,
      raw: { title: 'secret@example.test' },
      tracer,
    });
    expect(sink.spans).toHaveLength(1);
    const [span] = sink.spans;
    expect(span).toMatchObject({
      name: 'action rename_note',
      kind: 'internal',
      status: 'unset',
      attributes: {
        'app.action.name': 'rename_note',
        'app.action.effect': 'write',
        'app.actor': 'person',
        'app.role': 'editor',
        'app.action.outcome': 'ok',
      },
    });
    expect(JSON.stringify(sink.spans)).not.toContain('secret@example.test');
  });

  it('the actor option reaches app.actor', async () => {
    const { sink, tracer } = setup();
    await dispatch({ registry, action: rename, ctx, raw: { title: 'x' }, tracer, actor: 'agent' });
    expect(sink.spans[0]?.attributes['app.actor']).toBe('agent');
  });

  it('a bad input is `refused` with no error status; an unexpected throw is `error`', async () => {
    const { sink, tracer } = setup();
    await expect(
      dispatch({ registry, action: rename, ctx, raw: { title: '' }, tracer }),
    ).rejects.toBeInstanceOf(ActionError);
    await expect(dispatch({ registry, action: crash, ctx, raw: {}, tracer })).rejects.toThrow(
      'hidden detail',
    );
    await expect(
      dispatch({
        registry,
        action: refuse,
        ctx,
        raw: {},
        tracer,
        gate: async () => {
          throw new HttpError(503, 'maintenance', 'Down.');
        },
      }),
    ).rejects.toBeInstanceOf(HttpError);
    expect(sink.spans.map((s) => [s.attributes['app.action.outcome'], s.status])).toEqual([
      ['refused', 'unset'],
      ['error', 'error'],
      ['refused', 'unset'],
    ]);
    expect(sink.spans[1]?.attributes['error.type']).toBe('Error');
    expect(JSON.stringify(sink.spans)).not.toContain('hidden detail');
    expect(JSON.stringify(sink.spans)).not.toContain('secret@example.test');
  });

  it('without a tracer it behaves as before', async () => {
    const outcome = await dispatch({ registry, action: rename, ctx, raw: { title: 'x' } });
    expect(outcome.result).toEqual({ saved: 'x' });
  });
});

describe('actionRoutes spans and captures', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  async function start() {
    const { sink, tracer } = setup();
    const captures: Record<string, unknown>[] = [];
    const made = createApiServer({
      routes: actionRoutes(registry, {
        ip: () => '127.0.0.1',
        tracer,
        errors: { capture: (e) => void captures.push(e as unknown as Record<string, unknown>) },
      }),
      settings: { allowedOrigins: ['https://app.example.test'], publicHosts: [] },
      authenticate: async () => user,
      log: silentLogger,
    });
    server = made;
    await new Promise<void>((r) => made.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(made.address() as AddressInfo).port}`;
    return { sink, captures, base };
  }

  it('a run makes the action span; a refusal is not captured; a crash is, once', async () => {
    const { sink, captures, base } = await start();
    const ok = await fetch(`${base}/api/notes/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://app.example.test' },
      body: JSON.stringify({ title: 'secret@example.test' }),
    });
    expect(ok.status).toBe(200);
    expect((await fetch(`${base}/api/refuse`)).status).toBe(400);
    expect((await fetch(`${base}/api/crash`)).status).toBe(500);
    const actionSpans = sink.spans.filter((s) => s.name.startsWith('action '));
    expect(actionSpans.map((s) => s.attributes['app.action.outcome'])).toEqual([
      'ok',
      'refused',
      'error',
    ]);
    expect(JSON.stringify(sink.spans)).not.toContain('secret@example.test');
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({ source: 'action', location: 'crash' });
    expect((captures[0]?.error as Error | undefined)?.message).toContain('hidden detail');
  });
});
