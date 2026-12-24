import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { defineAction } from '../src/actions/define.ts';
import { actionRoutes as serverActionRoutes } from '../src/actions/http.ts';
import {
  assertContractAgrees,
  assertResponseMatches,
  buildOpenApi,
  contractChanges,
  type OpenApiDocument,
  openApiRoute,
  serializeOpenApi,
} from '../src/contract/index.ts';
import { createApiServer } from '../src/http/server.ts';
import type { Principal } from '../src/http/types.ts';
import { silentLogger } from '../src/log/logger.ts';
import {
  actionRoutes,
  actions,
  listTools,
  registry,
  roleRank,
  routes,
  security,
} from './fixtures/contract-actions.ts';

const build = () => buildOpenApi({ title: 'Fixture', actions, routes, security });
const agentRoleCap = { role: 'editor', rank: roleRank };
const agree = async (over: Partial<Parameters<typeof assertContractAgrees>[0]> = {}) =>
  assertContractAgrees({
    actions,
    document: build(),
    tools: await listTools(),
    routes: actionRoutes,
    agentRoleCap,
    ...over,
  });

describe('buildOpenApi', () => {
  it('matches the committed fixture and is byte-identical twice', async () => {
    const text = serializeOpenApi(build());
    expect(serializeOpenApi(build())).toBe(text);
    await expect(text).toMatchFileSnapshot('./fixtures/openapi.fixture.json');
  });

  it('describes each shape', () => {
    const doc = build();
    const p = doc.paths;
    // generic door dropped; unbound actions have literal paths; the action's own route is not doubled
    expect(Object.keys(p)).not.toContain('/api/actions/{name}');
    expect(p['/api/actions/count_notes']?.post?.operationId).toBe('count_notes');
    expect(Object.keys(p['/api/notes/{id}'] ?? {})).toEqual(['get', 'patch']);
    expect(p['/api/docs/{rest}']?.get?.parameters).toEqual([
      { name: 'rest', in: 'path', required: true, schema: { type: 'string' }, 'x-splat': true },
    ]);
    const list = p['/api/notes']?.get?.parameters as Record<string, unknown>[];
    expect(list.find((q) => q.name === 'tag')).toMatchObject({ style: 'form', explode: true });
    // x-maxBytes, never a bare maxBytes
    const text = serializeOpenApi(doc);
    expect(text).toContain('"x-maxBytes": 1048576');
    expect(text).not.toMatch(/"maxBytes"/);
    // public route has empty security; MCP uses OAuth only there
    expect(p['/api/health']?.get?.security).toEqual([]);
    expect(p['/api/mcp']?.post?.security).toEqual([{ agentOAuth: ['agent'] }]);
    expect(doc.components.securitySchemes).toHaveProperty('session');
    // the envelope: object form adds ok, value form wraps, none is ok alone
    const reply = (path: string, m: string) =>
      JSON.stringify(((p[path]?.[m] ?? {}).responses as Record<string, unknown>)['200']);
    expect(reply('/api/vault', 'delete')).toContain('"result"');
    expect(reply('/api/notes/{id}', 'get')).toContain('"ok"');
    expect(reply('/api/actions/touch_note', 'post')).not.toContain('"result"');
  });

  it('throws on a duplicate operationId', () => {
    const dup = defineAction({
      name: 'get_health',
      title: 'x',
      description: 'x',
      effect: 'read',
      role: 'viewer',
      input: { type: 'object' },
      run: async () => undefined,
    });
    expect(() => buildOpenApi({ title: 'x', actions: [dup], routes, security })).toThrow(
      /operationId "get_health"/,
    );
  });

  it('can drop the generic door: an unbound action takes its input as the body', () => {
    const doc = buildOpenApi({ title: 'x', actions, routes, security, genericDoor: false });
    const body = doc.paths['/api/actions/touch_note']?.post?.requestBody as {
      content: Record<string, { schema: { properties: object } }>;
    };
    expect(Object.keys(body.content['application/json']?.schema.properties ?? {})).toEqual(['id']);
  });
});

describe('assertContractAgrees', () => {
  it('passes on the fixture, x-maxBytes included', async () => {
    await expect(agree()).resolves.toBeUndefined();
  });

  it('names the action when a tool has an altered input', async () => {
    const tools = await listTools();
    const t = tools.find((x) => x.name === 'rename_note');
    if (t) t.inputSchema = { type: 'object', properties: { id: { type: 'string' } } };
    await expect(agree({ tools })).rejects.toThrow(/rename_note: the MCP tool's inputSchema/);
  });

  it('names the action when an operation is dropped', async () => {
    const document = build();
    delete document.paths['/api/notes']?.get;
    await expect(agree({ document })).rejects.toThrow(/list_notes: no operation/);
  });

  it('names the action when the route table has a wrong path', async () => {
    const routesBad = {
      ...actionRoutes,
      get_note: { method: 'GET', path: '/api/note/:id', body: 'query' },
    } as const;
    await expect(agree({ routes: routesBad })).rejects.toThrow(
      /get_note: the client's route table/,
    );
  });

  it('names the action when a tool exists for a sensitive action', async () => {
    const tools = await listTools();
    tools.push({ name: 'show_key', description: 'x', inputSchema: { type: 'object' } });
    await expect(agree({ tools })).rejects.toThrow(
      /show_key: the MCP door lists a tool for an action an agent may not use/,
    );
  });

  it('names an input or output that differs in the document', async () => {
    const document = build();
    const text = serializeOpenApi(document).replace('"minLength": 1', '"minLength": 2');
    await expect(agree({ document: JSON.parse(text) as OpenApiDocument })).rejects.toThrow(
      /rename_note: the document's input properties/,
    );
    const doc3 = JSON.parse(serializeOpenApi(document)) as OpenApiDocument;
    const ok = doc3.paths['/api/notes/{id}']?.get?.responses as Record<
      string,
      { content: Record<string, { schema: object }> }
    >;
    const content = ok['200']?.content['application/json'];
    if (content) content.schema = { type: 'object' };
    await expect(agree({ document: doc3 })).rejects.toThrow(/get_note: the success reply/);
  });

  it('checks the assistant tools', async () => {
    await agree({ assistantTools: [{ name: 'get_note', input_schema: actions[0]?.input ?? {} }] });
    await expect(
      agree({ assistantTools: [{ name: 'get_note', input_schema: { type: 'object' } }] }),
    ).rejects.toThrow(/get_note: the assistant's input_schema/);
  });
});

describe('assertResponseMatches', () => {
  const doc = build();
  it('accepts a matching body and refuses a wrong one, by concrete path', () => {
    assertResponseMatches(doc, 'GET', '/api/health', 200, { ok: true, uptimeSec: 3 });
    expect(() => assertResponseMatches(doc, 'GET', '/api/health', 200, { ok: true })).toThrow(
      /uptimeSec: is required/,
    );
    assertResponseMatches(doc, 'GET', '/api/notes/n1', 200, {
      id: 'n1',
      title: 'T',
      at: '2026-01-01T00:00:00Z',
      ok: true,
    });
    expect(() =>
      assertResponseMatches(doc, 'GET', '/api/notes/n1', 200, { id: 'n1', ok: true }),
    ).toThrow(/does not match/);
  });
  it('reads an error from the shared ApiError', () => {
    assertResponseMatches(doc, 'GET', '/api/notes/n1', 404, {
      ok: false,
      error: { code: 'unknown_action', message: 'no' },
    });
    expect(() => assertResponseMatches(doc, 'GET', '/api/nothing', 200, {})).toThrow(
      /no operation/,
    );
  });
});

/* a loosely typed JSON node: the tests edit documents by path */
// oxlint-disable-next-line typescript/no-explicit-any
type J = any;

describe('contractChanges', () => {
  const clone = () => JSON.parse(serializeOpenApi(build())) as OpenApiDocument;
  const op = (d: OpenApiDocument, path: string, m: string) =>
    d.paths[path]?.[m] as Record<string, J>;
  it('classifies one of each breaking kind, and additive ones', () => {
    const base = clone();
    expect(contractChanges(base, clone())).toEqual({ breaking: [], additive: [] });

    const removed = clone();
    delete removed.paths['/api/notes']?.get;
    expect(contractChanges(base, removed).breaking.join('\n')).toMatch(
      /list_notes: operation removed/,
    );

    const moved = clone();
    const item = moved.paths['/api/vault'];
    if (item) {
      moved.paths['/api/vault2'] = item;
      delete moved.paths['/api/vault'];
    }
    expect(contractChanges(base, moved).breaking.join('\n')).toMatch(/purge_vault: moved/);

    const req = clone();
    const body = op(req, '/api/notes/{id}', 'patch').requestBody.content['application/json'].schema;
    body.properties.extra = { type: 'string' };
    body.required = ['title', 'extra'];
    expect(contractChanges(base, req).breaking.join('\n')).toMatch(
      /rename_note: new required input extra/,
    );

    const removedOut = clone();
    const outProps = op(removedOut, '/api/notes/{id}', 'get').responses['200'].content[
      'application/json'
    ].schema.properties;
    delete outProps.title;
    expect(contractChanges(base, removedOut).breaking.join('\n')).toMatch(
      /get_note: output property title removed/,
    );

    const optional = clone();
    const sch = op(optional, '/api/notes/{id}', 'get').responses['200'].content['application/json']
      .schema;
    sch.required = sch.required.filter((r: string) => r !== 'title');
    expect(contractChanges(base, optional).breaking.join('\n')).toMatch(/title is now optional/);

    const nullable = clone();
    const s2 = op(nullable, '/api/notes/{id}', 'get').responses['200'].content['application/json']
      .schema;
    s2.properties.title = { anyOf: [{ type: 'string' }, { type: 'null' }] };
    expect(contractChanges(base, nullable).breaking.join('\n')).toMatch(/title is now nullable/);

    const typed = clone();
    const s3 = op(typed, '/api/notes/{id}', 'get').responses['200'].content['application/json']
      .schema;
    s3.properties.title = { type: 'integer' };
    expect(contractChanges(base, typed).breaking.join('\n')).toMatch(
      /title changed type from string to integer/,
    );

    const enumed = clone();
    const baseEnum = clone();
    op(baseEnum, '/api/notes/{id}', 'patch').requestBody.content[
      'application/json'
    ].schema.properties.title = { type: 'string', enum: ['a', 'b'] };
    op(enumed, '/api/notes/{id}', 'patch').requestBody.content[
      'application/json'
    ].schema.properties.title = { type: 'string', enum: ['a'] };
    expect(contractChanges(baseEnum, enumed).breaking.join('\n')).toMatch(/enum value "b" removed/);

    // narrowing a plain string to a list, or widening a list to a plain string, says so too
    const gained = contractChanges(base, enumed);
    expect(gained.breaking.join('\n')).toMatch(/title now only accepts "a"/);
    expect(contractChanges(enumed, base).additive.join('\n')).toMatch(
      /title is no longer limited to "a"/,
    );

    const strict = clone();
    const baseStrict = clone();
    const strictProps = (d: OpenApiDocument) =>
      op(d, '/api/auth/sign-in', 'post').requestBody.content['application/json'].schema;
    delete strictProps(strict).properties.email;
    expect(contractChanges(baseStrict, strict).breaking.join('\n')).toMatch(
      /post_auth_sign_in: input property email removed/,
    );

    const added = clone();
    op(added, '/api/notes/{id}', 'get').responses['200'].content[
      'application/json'
    ].schema.properties.extra = { type: 'string' };
    const c = contractChanges(base, added);
    expect(c.breaking).toEqual([]);
    expect(c.additive.join('\n')).toMatch(/new output property extra/);
  });
});

describe('openApiRoute', () => {
  const viewer: Principal = { id: 'v', name: 'V', email: 'v@example.test', role: 'viewer' };
  const admin: Principal = { id: 'a', name: 'A', email: 'a@example.test', role: 'admin' };
  const route = openApiRoute({
    build: { title: 'Fixture', security },
    registry,
    routes,
    authorize: (p, r) => r.auth !== 'admin' || p.role === 'admin',
  });
  async function fetchAs(p: Principal, served = route): Promise<string> {
    const server: Server = createApiServer({
      routes: [served],
      settings: { allowedOrigins: [], publicHosts: [] },
      authenticate: async () => p,
      log: silentLogger,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const res = await fetch(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/openapi.json`,
        {
          headers: { cookie: 'x=1' },
        },
      );
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      return await res.text();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }
  it("an app's real action routes in `routes` do not show a viewer an admin action's path", async () => {
    // actionRoutes emits a route per bound action, admin ones too, each at auth 'user'
    const withActionRoutes = openApiRoute({
      build: { title: 'Fixture', security },
      registry,
      routes: [...routes, ...serverActionRoutes(registry, { ip: () => '127.0.0.1' })],
      authorize: (p, r) => r.auth !== 'admin' || p.role === 'admin',
    });
    const v = await fetchAs(viewer, withActionRoutes);
    expect(v).not.toContain('/api/vault');
    expect(v).not.toContain('delete_api_vault');
    expect(await fetchAs(admin, withActionRoutes)).toContain('/api/vault');
  });

  it('is rebuilt per caller: a viewer learns nothing an admin alone may do', async () => {
    const [v, a] = [await fetchAs(viewer), await fetchAs(admin)];
    for (const secret of [
      'purge_vault',
      'Purge the vault',
      'vaultadmin',
      'Vault audit trail',
      '/api/vault',
    ]) {
      expect(v).not.toContain(secret);
      expect(a).toContain(secret);
    }
    expect(v).not.toContain('"vault"');
    expect(a).toContain('"vault"');
    expect((JSON.parse(v) as OpenApiDocument).info.version).not.toBe(
      (JSON.parse(a) as OpenApiDocument).info.version,
    );
    expect(Object.keys((JSON.parse(v) as OpenApiDocument).paths)).not.toContain(
      '/api/actions/{name}',
    );
  });
});
