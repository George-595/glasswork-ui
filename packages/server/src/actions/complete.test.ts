import { describe, expect, it, vi } from 'vitest';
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
const flagged = (name: string, path: string, flags: Record<string, unknown>) =>
  defineAction({
    name,
    title: name,
    description: `${name}.`,
    effect: 'read',
    role: 'viewer',
    http: { method: 'GET', path },
    input: { type: 'object', properties: {} },
    run: async () => ({}),
    ...flags,
  });
const mixed = createActionRegistry(
  [
    action('list_notes', 'GET', '/api/notes'),
    flagged('read_secret', '/api/secret', { sensitive: true }),
    flagged('manage_agents', '/api/agents', { agent: false }),
    flagged('wipe', '/api/wipe', { effect: 'write', confirm: true }),
  ],
  { roleRank },
);
const mixedRoutes = [
  { method: 'GET', path: '/api/notes' },
  { method: 'GET', path: '/api/secret' },
  { method: 'GET', path: '/api/agents' },
  { method: 'GET', path: '/api/wipe' },
  { method: 'GET', path: '/api/health' },
];
const mech = (path: string) => ({
  method: 'GET',
  path,
  reason: 'a page-only call, nothing to act on',
  kind: 'mechanism' as const,
});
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
    expect(c).toMatchObject({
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

  it('reports no new finding for a complete app with kinded exemptions', () => {
    const c = agentCompleteness(routes, registry, [{ ...health, kind: 'mechanism' }]);
    expect(c.unkinded).toEqual([]);
    expect(c.badCover).toEqual([]);
    expect(c.undecided).toEqual([]);
    expect(c.hiddenBound).toEqual([]);
  });
});

describe('exemption kinds', () => {
  const kinded = (e: object) => ({ ...health, ...e });

  it('lists an exemption with no kind, or one that is not a kind', () => {
    const c = agentCompleteness(routes, registry, [health]);
    expect(c.unkinded).toEqual(['GET /api/health']);
    expect(agentCompleteness(routes, registry, [kinded({ kind: 'whatever' })]).unkinded).toEqual([
      'GET /api/health',
    ]);
  });

  it('accepts a cover that names offered actions', () => {
    const c = agentCompleteness(routes, registry, [
      kinded({ kind: 'covered', coveredBy: ['list_notes'] }),
    ]);
    expect(c.badCover).toEqual([]);
  });

  it('lists a cover with no names, an unknown action, an agent: false one and a sensitive one', () => {
    const cover = (coveredBy?: string[]) =>
      agentCompleteness(mixedRoutes, mixed, [kinded({ kind: 'covered', coveredBy })]).badCover;
    expect(cover()).toEqual(['GET /api/health']);
    expect(cover([])).toEqual(['GET /api/health']);
    expect(cover(['no_such_action'])).toEqual(['GET /api/health']);
    expect(cover(['manage_agents'])).toEqual(['GET /api/health']);
    expect(cover(['read_secret'])).toEqual(['GET /api/health']);
    expect(cover(['wipe'])).toEqual(['GET /api/health']);
    expect(cover(['list_notes', 'read_secret'])).toEqual(['GET /api/health']);
    expect(cover(['list_notes'])).toEqual([]);
  });

  it('lists a human-only exemption with an empty or missing decision', () => {
    const undecided = (decision?: string) =>
      agentCompleteness(routes, registry, [kinded({ kind: 'human-only', decision })]).undecided;
    expect(undecided()).toEqual(['GET /api/health']);
    expect(undecided('  ')).toEqual(['GET /api/health']);
    expect(undecided('George, 21 Dec 2026')).toEqual([]);
  });

  it('lists a route bound to a never-offered action that is not exempt', () => {
    const c = agentCompleteness(mixedRoutes, mixed, [mech('/api/health')]);
    expect(c.hiddenBound).toEqual(['GET /api/secret', 'GET /api/agents', 'GET /api/wipe']);
    expect(c.uncovered).toEqual([]);
  });

  it('lets a route bound to a never-offered action be exempt, and flags one bound to an offered action', () => {
    const c = agentCompleteness(mixedRoutes, mixed, [
      mech('/api/health'),
      mech('/api/secret'),
      mech('/api/agents'),
      mech('/api/wipe'),
      mech('/api/notes'),
    ]);
    expect(c.hiddenBound).toEqual([]);
    expect(c.doubled).toEqual(['GET /api/notes']);
  });

  it('takes an offered predicate: what counts as offered follows the app', () => {
    const exempt = [mech('/api/health'), mech('/api/secret')];
    const everything = { offered: () => true };
    const c = agentCompleteness(mixedRoutes, mixed, exempt, everything);
    expect(c.doubled).toEqual(['GET /api/secret']);
    expect(c.hiddenBound).toEqual([]);
    const noteOnly = { offered: (a: { name: string }) => a.name === 'list_notes' };
    const d = agentCompleteness(
      mixedRoutes,
      mixed,
      [kinded({ kind: 'covered', coveredBy: ['wipe'] })],
      noteOnly as never,
    );
    expect(d.badCover).toEqual(['GET /api/health']);
    const e = agentCompleteness(
      mixedRoutes,
      mixed,
      [kinded({ kind: 'covered', coveredBy: ['wipe'] })],
      everything,
    );
    expect(e.badCover).toEqual([]);
  });
});

describe('assertAgentComplete, strict or not', () => {
  it('warns once, naming every new finding, and does not throw without strict', () => {
    const warn = vi.fn<(message: string) => void>();
    expect(() => assertAgentComplete(mixedRoutes, mixed, [health], { warn })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0]?.[0] ?? '';
    expect(message).toMatch(/^4 agent-completeness findings \(pass strict: true to fail on them\)/);
    expect(message).toMatch(/GET \/api\/health: exempt without a kind/);
    expect(message).toMatch(/GET \/api\/secret: bound to an action no agent is offered/);
  });

  it('throws on the same findings with strict: true', () => {
    expect(() =>
      assertAgentComplete(mixedRoutes, mixed, [health], { strict: true, warn: () => {} }),
    ).toThrow(/exempt without a kind[\s\S]*GET \/api\/secret: bound to an action no agent/);
    expect(() =>
      assertAgentComplete(
        mixedRoutes,
        mixed,
        [
          { ...health, kind: 'human-only' },
          { ...mech('/api/secret'), kind: 'covered' },
          mech('/api/agents'),
          mech('/api/wipe'),
        ],
        { strict: true },
      ),
    ).toThrow(/covered, but coveredBy is empty[\s\S]*human-only without a decision/);
  });

  it('passes strict when every exemption is kinded and every hidden route exempt', () => {
    expect(() =>
      assertAgentComplete(
        mixedRoutes,
        mixed,
        [mech('/api/health'), mech('/api/secret'), mech('/api/agents'), mech('/api/wipe')],
        { strict: true },
      ),
    ).not.toThrow();
  });

  it('does not warn when there is nothing to say', () => {
    const warn = vi.fn<(message: string) => void>();
    assertAgentComplete(routes, registry, [{ ...health, kind: 'mechanism' }], { warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it('still throws on the old lists whatever strict is', () => {
    expect(() =>
      assertAgentComplete(
        routes,
        registry,
        [{ method: 'GET', path: '/api/notes', reason: 'a page needs it as a route' }, health],
        { warn: () => {} },
      ),
    ).toThrow(/an action offered to agents and exempt/);
  });
});
