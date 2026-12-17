import { describe, expect, it } from 'vitest';
import { HttpError } from '../http/errors.ts';
import type { Principal } from '../http/types.ts';
import { defineAction } from './define.ts';
import { dispatch, gateRequestFor } from './dispatch.ts';
import { ActionError, createActionRegistry } from './registry.ts';

const user: Principal = { id: 'u1', name: 'A', email: 'a@example.test', role: 'editor' };
const ctx = { user, ip: '127.0.0.1', now: new Date(0), actor: { kind: 'person' as const } };
const ran: string[] = [];

const getFile = defineAction({
  name: 'get_file',
  title: 'Get a file',
  description: 'Reads a file.',
  effect: 'read',
  role: 'viewer',
  http: { method: 'GET', path: '/api/files/:id' },
  input: {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1 } },
    required: ['id'],
  },
  run: async (_c, i) => {
    ran.push(i.id);
    return { id: i.id };
  },
});
const rename = defineAction({
  name: 'rename_note',
  title: 'Rename',
  description: 'Renames.',
  effect: 'write',
  role: 'editor',
  input: { type: 'object', properties: { title: { type: 'string' } } },
  run: async () => ({}),
});
const registry = createActionRegistry([getFile, rename], {
  roleRank: { viewer: 0, editor: 1, admin: 2 } as Record<string, number>,
});

describe('gateRequestFor', () => {
  it('fills the route path from the input, so a gate sees the real URL', () => {
    expect(gateRequestFor(getFile, { id: 'f 1/x' })).toEqual({
      method: 'GET',
      path: '/api/files/f%201%2Fx',
    });
  });
  it('uses the generic door for an action with no route', () => {
    expect(gateRequestFor(rename, {})).toEqual({
      method: 'POST',
      path: '/api/actions/rename_note',
    });
  });
  it('leaves a segment the input lacks as the pattern', () => {
    expect(gateRequestFor(getFile, {}).path).toBe('/api/files/:id');
  });
});

describe('dispatch', () => {
  it('gates, checks, then runs', async () => {
    ran.length = 0;
    const seen: unknown[] = [];
    const out = await dispatch({
      registry,
      action: getFile,
      ctx,
      raw: { id: 'f_1' },
      gate: async (r) => {
        seen.push(r);
      },
    });
    expect(out.result).toEqual({ id: 'f_1' });
    expect(seen).toEqual([{ principal: user, method: 'GET', path: '/api/files/f_1' }]);
  });

  it('a refusing gate stops it before the check and the run', async () => {
    ran.length = 0;
    await expect(
      dispatch({
        registry,
        action: getFile,
        ctx,
        raw: {},
        gate: async () => {
          throw new HttpError(503, 'maintenance', 'Down.');
        },
      }),
    ).rejects.toMatchObject({ code: 'maintenance' });
    expect(ran).toEqual([]);
  });

  it('an invalid input is the registry ActionError and nothing runs', async () => {
    ran.length = 0;
    await expect(dispatch({ registry, action: getFile, ctx, raw: {} })).rejects.toBeInstanceOf(
      ActionError,
    );
    expect(ran).toEqual([]);
  });
});
