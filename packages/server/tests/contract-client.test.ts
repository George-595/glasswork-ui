import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gateRequestFor } from '../src/actions/dispatch.ts';
import { type ActionRoutes, createActionClient, type SendRequest } from '../src/client/index.ts';
import { actionRoutes, actions } from './fixtures/contract-actions.ts';

type C = Record<string, { input: unknown; output: unknown }>;

function make(routes: ActionRoutes = actionRoutes) {
  const sent: SendRequest[] = [];
  const client = createActionClient<C>(routes, async (req) => {
    sent.push(req);
    return { ok: true };
  });
  return { client, sent };
}

describe('createActionClient', () => {
  it('json: fills and encodes the path, sends the rest as the body', async () => {
    const { client, sent } = make();
    await client.call('rename_note', { id: 'a b/c', title: 'New' });
    expect(sent[0]).toEqual({
      method: 'PATCH',
      path: '/api/notes/a%20b%2Fc',
      json: { title: 'New' },
    });
  });

  it('query: repeats array keys, writes booleans, skips undefined', async () => {
    const { client, sent } = make();
    await client.call('list_notes', { tag: ['a', 'b c'], archived: false, limit: undefined });
    expect(sent[0]).toEqual({ method: 'GET', path: '/api/notes?tag=a&tag=b%20c&archived=false' });
    await client.call('get_note', { id: 'n1' });
    expect(sent[1]?.path).toBe('/api/notes/n1');
    expect(sent[1]?.json).toBeUndefined();
  });

  it('input: wraps the whole input', async () => {
    const { client, sent } = make();
    await client.call('count_notes', { tag: 't' });
    expect(sent[0]).toEqual({
      method: 'POST',
      path: '/api/actions/count_notes',
      json: { input: { tag: 't' } },
    });
  });

  it('raw: hands the file as the body', async () => {
    const { client, sent } = make();
    const file = new Blob(['x'], { type: 'image/png' });
    await client.call('upload_avatar', { file });
    expect(sent[0]).toEqual({ method: 'PUT', path: '/api/account/avatar', file });
  });

  it('splat segments keep their slashes, each part encoded; a missing path value throws', async () => {
    const { client, sent } = make({
      docs: { method: 'GET', path: '/api/docs/*rest', body: 'query' },
    });
    await client.call('docs', { rest: 'a b/c' });
    expect(sent[0]?.path).toBe('/api/docs/a%20b/c');
    await expect(client.call('docs', {})).rejects.toThrow(/"rest" is needed/);
  });

  it('path() equals the path the server hands its gate for the same input', () => {
    const { client } = make();
    const action = actions.find((a) => a.name === 'get_note');
    const put = actions.find((a) => a.name === 'rename_note');
    if (!action || !put) throw new Error('fixture lacks get_note or rename_note');
    for (const input of [{ id: 'n1' }, { id: 'a b/c?d' }]) {
      expect(client.path('get_note', input)).toBe(gateRequestFor(action, input).path);
    }
    expect(client.path('rename_note', { id: 'x y', title: 't' })).toBe(
      gateRequestFor(put, { id: 'x y', title: 't' }).path,
    );
  });

  it('is browser-safe: the file has no import at all', () => {
    const source = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(|from\s+['"]node:/);
  });
});
