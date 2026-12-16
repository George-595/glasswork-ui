import { describe, expect, it } from 'vitest';
import { agentCompleteness, assertAgentComplete } from './complete.ts';
import { defineAction } from './define.ts';
import { createActionRegistry } from './registry.ts';

const roleRank = { viewer: 0, editor: 1 } as Record<string, number>;
const action = (name: string, method: 'GET' | 'PATCH', path: string) =>
  defineAction({
    name,
    title: name,
    description: `${name}.`,
    effect: method === 'GET' ? 'read' : 'write',
    role: 'viewer',
    http: { method, path },
    input: {
      type: 'object',
      properties: path.includes(':id') ? { id: { type: 'string' } } : {},
    },
    run: async () => ({}),
  });
const registry = createActionRegistry(
  [action('list_notes', 'GET', '/api/notes'), action('rename_note', 'PATCH', '/api/notes/:id')],
  { roleRank },
);
const health = { method: 'GET', path: '/api/health', reason: 'the load balancer probe' };
const routes = [
  { method: 'GET', path: '/api/notes' },
  { method: 'PATCH', path: '/api/notes/:noteId' },
  { method: 'GET', path: '/api/health' },
];

describe('assertAgentComplete', () => {
  it('passes when every route is an action or exempt with a reason', () => {
    expect(() => assertAgentComplete(routes, registry, [health])).not.toThrow();
  });

  it('names a route that is neither, and says what to do', () => {
    const more = [...routes, { method: 'POST', path: '/api/upload' }];
    expect(() => assertAgentComplete(more, registry, [health])).toThrow(
      /POST \/api\/upload: neither an action nor exempt/,
    );
  });

  it('refuses an exemption without a reason, one that is also an action, and a stale one', () => {
    const c = agentCompleteness(routes, registry, [
      { ...health, reason: ' ' },
      { method: 'GET', path: '/api/notes', reason: 'a page needs it as a route' },
      { method: 'GET', path: '/api/gone', reason: 'a route that was removed' },
    ]);
    expect(c).toEqual({
      duplicate: [],
      uncovered: [],
      unexplained: ['GET /api/health'],
      doubled: ['GET /api/notes'],
      stale: ['GET /api/gone'],
      unserved: [],
    });
  });

  it('refuses an exemption listed twice', () => {
    expect(agentCompleteness(routes, registry, [health, health]).duplicate).toEqual([
      'GET /api/health',
    ]);
  });

  it('matches whatever the params are called and whatever case the method is in', () => {
    const c = agentCompleteness([{ method: 'patch', path: '/api/notes/:x' }], registry, []);
    expect(c.uncovered).toEqual([]);
  });

  it('notices an action binding the route table does not serve', () => {
    const c = agentCompleteness(routes.slice(1), registry, [health]);
    expect(c.unserved).toEqual(['GET /api/notes']);
  });
});
