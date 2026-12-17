import { createHash } from 'node:crypto';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { defineAction } from './actions/define.ts';
import { actionBodyLimit, actionRoutes } from './actions/http.ts';
import { createActionRegistry } from './actions/registry.ts';
import { fileResult } from './http/file.ts';
import { createApiServer } from './http/server.ts';
import type { Principal } from './http/types.ts';
import { silentLogger } from './log/logger.ts';
import {
  createMcpRoutes,
  MCP_BLOB_MAX_BYTES,
  MCP_IMAGE_MAX_BYTES,
  memoryAudit,
  memoryGrants,
} from './mcp/door.ts';
import { fileInput, MAX_FILE_BYTES, sniffFileType, validate } from './schema.ts';

/* File inputs and outputs end to end (docs/ASSISTANT-AND-FILES.md, B): the schema, a raw body on
   the page's route, the per-action body limits, the safe download headers, and MCP content. */

const KB = 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (extra = 50) => Buffer.concat([PNG, Buffer.alloc(extra, 1)]);
const jpeg = (extra = 50) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(extra, 2)]);
const pdf = (extra = 50) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(extra, 3)]);
const gif = () => Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20, 4)]);
const webp = () =>
  Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([1, 0, 0, 0]),
    Buffer.from('WEBP'),
    Buffer.alloc(9),
  ]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('fileInput and validate', () => {
  const schema = {
    type: 'object',
    properties: { file: fileInput({ maxBytes: 1000, types: ['image/png', 'application/pdf'] }) },
    required: ['file'],
  } as const;
  const ok = (bytes: Buffer) => validate(schema, { file: bytes.toString('base64') });

  it('sniffs png, jpeg, webp, gif and pdf', () => {
    expect([png(), jpeg(), webp(), gif(), pdf()].map(sniffFileType)).toEqual([
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif',
      'application/pdf',
    ]);
    expect(sniffFileType(Buffer.from('<svg/>'))).toBeNull();
  });
  it('gives run the bytes, the sniffed type and the size', () => {
    const r = ok(png());
    expect(r.ok && r.value.file).toMatchObject({ type: 'image/png', size: png().length });
    expect(r.ok && Buffer.from(r.value.file.bytes).equals(png())).toBe(true);
  });
  it('refuses a type that is not allowed, whatever the bytes claim to be', () => {
    expect(ok(jpeg())).toMatchObject({ ok: false, error: expect.stringContaining('PNG or PDF') });
    expect(ok(Buffer.from('<html><script>1</script></html>')).ok).toBe(false);
  });
  it('refuses junk base64, whitespace, a data: prefix and an empty string', () => {
    const good = png().toString('base64');
    for (const bad of [
      `${good}!!`,
      `${good.slice(0, 8)} ${good.slice(8)}`,
      `data:image/png;base64,${good}`,
      '',
      'abc',
    ]) {
      expect({ bad, ok: validate(schema, { file: bad }).ok }).toEqual({ bad, ok: false });
    }
  });
  it('refuses a string longer than the base64 of maxBytes before decoding, and a body over maxBytes', () => {
    const long = validate(schema, { file: 'A'.repeat(Math.ceil(1000 / 3) * 4 + 4) });
    expect(long).toMatchObject({ ok: false, error: expect.stringContaining('at most 1000 bytes') });
    expect(ok(Buffer.concat([PNG, Buffer.alloc(1000)])).ok).toBe(false);
    expect(ok(Buffer.concat([PNG, Buffer.alloc(1000 - PNG.length)])).ok).toBe(true);
  });
  it('takes no object from JSON as a file', () => {
    expect(
      validate(schema, { file: { bytes: new Uint8Array([1]), type: 'image/png', size: 1 } }).ok,
    ).toBe(false);
  });
  it('throws at definition for a type it cannot sniff, and for a size over 8 MiB', () => {
    expect(() => fileInput({ maxBytes: 10, types: ['text/html'] })).toThrow(/cannot verify/);
    expect(() => fileInput({ maxBytes: MAX_FILE_BYTES + 1, types: ['image/png'] })).toThrow(
      /maxBytes/,
    );
    expect(() => fileInput({ maxBytes: MAX_FILE_BYTES, types: ['image/png'] })).not.toThrow();
  });
  it('is redacted from the audit and logs by default', () => {
    const a = defineAction({
      name: 'put_file',
      title: 'Put',
      description: 'x',
      effect: 'write',
      role: 'viewer',
      input: {
        type: 'object',
        properties: { file: fileInput({ maxBytes: 10, types: ['image/png'] }) },
      },
      run: async () => ({}),
    });
    expect(a.redact).toEqual(['file']);
  });
  it('a raw body needs exactly one file field and nothing else but path segments', () => {
    const base = {
      name: 'put_file',
      title: 'Put',
      description: 'x',
      effect: 'write',
      role: 'viewer',
      run: async () => ({}),
    } as const;
    const file = fileInput({ maxBytes: 10, types: ['image/png'] });
    expect(() =>
      defineAction({
        ...base,
        http: { method: 'PUT', path: '/p', body: 'raw' },
        input: { type: 'object' },
      }),
    ).toThrow(/exactly one file/);
    expect(() =>
      defineAction({
        ...base,
        http: { method: 'PUT', path: '/p', body: 'raw' },
        input: { type: 'object', properties: { file, note: { type: 'string' } } },
      }),
    ).toThrow(/path segment/);
    expect(() =>
      defineAction({
        ...base,
        http: { method: 'GET', path: '/p', body: 'raw' },
        input: { type: 'object', properties: { file } },
      }),
    ).toThrow(/no body/);
    expect(() => defineAction({ ...base, grant: 'always', input: { type: 'object' } })).toThrow(
      /write always/,
    );
  });
});

/* ---- one server: the page's routes and the MCP door over the same actions ---- */

const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const person: Principal = { id: 'u1', name: 'P', email: 'p@example.test', role: 'admin' };
const AVATAR_MAX = 4 * KB;
const stored = new Map<string, { name: string; type: string; bytes: Buffer }>();
let lastInput: { type: string; size: number } | undefined;
let opened = 0;

const actions = [
  defineAction({
    name: 'set_avatar',
    title: 'Set avatar',
    description: 'Set it.',
    effect: 'write',
    role: 'viewer',
    http: { method: 'PUT', path: '/api/avatar', body: 'raw' },
    input: {
      type: 'object',
      properties: { file: fileInput({ maxBytes: AVATAR_MAX, types: ['image/png', 'image/jpeg'] }) },
      required: ['file'],
      additionalProperties: false,
    },
    run: async (_ctx, i) => {
      lastInput = { type: i.file.type, size: i.file.size };
      return { avatarUrl: '/api/files/a1' };
    },
  }),
  defineAction({
    name: 'get_file',
    title: 'Get a file',
    description: 'Reads one.',
    effect: 'read',
    role: 'viewer',
    grant: 'always',
    http: { method: 'GET', path: '/api/files/:id' },
    input: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    run: async (_ctx, i) => {
      const f = stored.get(i.id);
      if (!f) throw new Error('missing');
      return fileResult({
        open: async () => {
          opened += 1;
          return (async function* () {
            yield f.bytes;
          })();
        },
        name: f.name,
        type: f.type,
        size: f.bytes.length,
        sha256: sha(f.bytes),
      });
    },
  }),
  defineAction({
    name: 'upload_big',
    title: 'Upload big',
    description: 'Takes up to 2 MiB.',
    effect: 'write',
    role: 'viewer',
    input: {
      type: 'object',
      properties: { file: fileInput({ maxBytes: 2 * 1024 * KB, types: ['application/pdf'] }) },
      required: ['file'],
    },
    run: async (_ctx, i) => ({ size: i.file.size }),
  }),
  defineAction({
    name: 'rename_note',
    title: 'Rename',
    description: 'Ordinary.',
    effect: 'write',
    role: 'viewer',
    http: { method: 'POST', path: '/api/note' },
    input: { type: 'object', properties: { title: { type: 'string' } } },
    run: async (_ctx, i) => ({ n: (i.title ?? '').length }),
  }),
];

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  stored.clear();
  opened = 0;
  lastInput = undefined;
});

async function start() {
  const registry = createActionRegistry(actions, { roleRank });
  const grants = memoryGrants();
  const audit = memoryAudit();
  const made = createApiServer({
    routes: [
      ...actionRoutes(registry, { ip: () => '127.0.0.1' }),
      ...createMcpRoutes({
        registry,
        serverInfo: { name: 't', version: '1' },
        authenticate: async (t) =>
          t === 'tok'
            ? { principal: person, connection: { id: 'c1', clientName: 'Client' } }
            : null,
        grants,
        audit,
        resourceMetadataUrl: 'https://app.example.test/.well-known/x',
      }),
    ],
    settings: { allowedOrigins: [], publicHosts: [] },
    authenticate: async (cookie) => (cookie === 'sid=p' ? person : null),
    log: silentLogger,
  });
  server = made;
  await new Promise<void>((r) => made.listen(0, '127.0.0.1', () => r()));
  const port = (made.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  let n = 0;
  const call = async (name: string, args: object = {}) => {
    const res = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++n,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    // oxlint-disable-next-line typescript/no-explicit-any -- JSON-RPC answers are read loosely in tests
    return { status: res.status, json: (await res.json()) as any };
  };
  return { base, port, call, grants, audit };
}

/** node:http, not fetch: the server may answer and close before the body is sent. */
function send(
  port: number,
  headers: Record<string, string>,
  write: (req: ReturnType<typeof request>) => void,
  path = '/api/avatar',
  method = 'PUT',
): Promise<{ status: number; body: string; connection: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers: { cookie: 'sid=p', ...headers } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body, connection: res.headers.connection }),
        );
      },
    );
    req.on('error', (e) => (/EPIPE|ECONNRESET/.test(String(e)) ? undefined : reject(e)));
    write(req);
  });
}
const codeOf = (r: { body: string }) =>
  (JSON.parse(r.body) as { error: { code: string } }).error.code;

describe('a raw body on the action’s own route', () => {
  it('hands run the sniffed file', async () => {
    const { port } = await start();
    const r = await send(port, { 'content-type': 'image/png' }, (req) => req.end(png()));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, avatarUrl: '/api/files/a1' });
    expect(lastInput).toEqual({ type: 'image/png', size: png().length });
  });
  it('refuses a type lie, a wrong Content-Type and an empty body', async () => {
    const { port } = await start();
    for (const [body, type, status, code] of [
      [jpeg(), 'image/png', 415, 'unsupported_media_type'],
      [png(), 'text/html', 415, 'unsupported_media_type'],
      [Buffer.from('<svg/>'), 'image/png', 415, 'unsupported_media_type'],
      [Buffer.alloc(0), 'image/png', 400, 'empty_body'],
    ] as const) {
      const r = await send(port, { 'content-type': type }, (req) => req.end(body));
      expect([r.status, codeOf(r)]).toEqual([status, code]);
    }
    expect(lastInput).toBeUndefined();
  });
  it('accepts exactly maxBytes and refuses one more', async () => {
    const { port } = await start();
    const exact = Buffer.concat([PNG, Buffer.alloc(AVATAR_MAX - PNG.length)]);
    expect(
      (await send(port, { 'content-type': 'image/png' }, (req) => req.end(exact))).status,
    ).toBe(200);
    const over = Buffer.concat([exact, Buffer.alloc(1)]);
    expect((await send(port, { 'content-type': 'image/png' }, (req) => req.end(over))).status).toBe(
      413,
    );
  });
  it('refuses early on Content-Length, then drains and closes', async () => {
    const { port } = await start();
    const big = Buffer.alloc(AVATAR_MAX * 3, 7);
    const r = await send(
      port,
      { 'content-type': 'image/png', 'content-length': String(big.length) },
      (req) => req.end(big),
    );
    expect(r.status).toBe(413);
    expect(codeOf(r)).toBe('file_too_large');
    expect(r.connection).toBe('close');
  });
  it('counts bytes as they arrive when there is no Content-Length', async () => {
    const { port } = await start();
    const r = await send(port, { 'content-type': 'image/png' }, (req) => {
      req.write(PNG);
      for (let i = 0; i < 5; i += 1) req.write(Buffer.alloc(KB, 7));
      req.end();
    });
    expect([r.status, codeOf(r)]).toEqual([413, 'file_too_large']);
    expect(r.connection).toBe('close');
  });
});

describe('body limits are per action', () => {
  it('actionBodyLimit: only a file action takes more than the ordinary limit', () => {
    const [avatar, , , note] = actions;
    expect(actionBodyLimit(note as never, 64 * KB)).toBe(64 * KB);
    expect(actionBodyLimit(avatar as never, 64 * KB)).toBe(Math.ceil(AVATAR_MAX / 3) * 4 + 64 * KB);
  });
  it('an ordinary action is still refused above today’s limit, on its route', async () => {
    const { port } = await start();
    const body = JSON.stringify({ title: 'x'.repeat(70 * KB) });
    const r = await send(
      port,
      { 'content-type': 'application/json' },
      (req) => req.end(body),
      '/api/note',
      'POST',
    );
    expect(r.status).toBe(413);
  });
});

describe('sendFile through an action’s route', () => {
  const put = (id: string, name: string, type: string, bytes: Buffer) =>
    stored.set(id, { name, type, bytes });
  const get = (base: string, id: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/files/${id}`, { headers: { cookie: 'sid=p', ...headers } });

  it('sends an image inline with every safe header', async () => {
    const { base } = await start();
    put('i1', 'me.png', 'image/png', png());
    const res = await get(base, 'i1');
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'private, max-age=3600',
      vary: 'Cookie',
      etag: `"${sha(png())}"`,
    });
    expect(Buffer.from(await res.arrayBuffer()).equals(png())).toBe(true);
  });
  it('never sends a non-image inline: octet-stream and attachment with a safe name', async () => {
    const { base } = await start();
    put('h1', 'a"/b\r\n.html', 'text/html', Buffer.from('<script>1</script>'));
    put('p1', 'résumé.pdf', 'application/pdf', pdf());
    const html = await get(base, 'h1');
    expect(html.headers.get('content-type')).toBe('application/octet-stream');
    expect(html.headers.get('content-disposition')).toMatch(/^attachment; filename="a__b__\.html"/);
    const doc = await get(base, 'p1');
    expect(doc.headers.get('content-type')).toBe('application/octet-stream');
    expect(doc.headers.get('content-disposition')).toContain(
      "filename*=UTF-8''r%C3%A9sum%C3%A9.pdf",
    );
  });
  it('answers 304 on a matching ETag without opening the bytes', async () => {
    const { base } = await start();
    put('i1', 'me.png', 'image/png', png());
    const etag = `"${sha(png())}"`;
    for (const h of [etag, `W/"other", ${etag}`, '*']) {
      expect((await get(base, 'i1', { 'if-none-match': h })).status).toBe(304);
    }
    expect(opened).toBe(0);
    expect((await get(base, 'i1', { 'if-none-match': '"other"' })).status).toBe(200);
  });
});

describe('MCP', () => {
  const put = (id: string, name: string, type: string, bytes: Buffer) =>
    stored.set(id, { name, type, bytes });

  it('lists a read that needs a grant as not allowed, refuses it ungranted, runs it once granted', async () => {
    const { call, grants, audit } = await start();
    put('i1', 'me.png', 'image/png', png());
    const refused = await call('get_file', { id: 'i1' });
    expect(refused.json.result.isError).toBe(true);
    expect(refused.json.result.content[0].text).toMatch(/Not allowed yet/);
    expect(audit.rows.at(-1)?.code).toBe('not_granted');
    expect(opened).toBe(0);
    grants.grant('c1', 'get_file');
    const ran = await call('get_file', { id: 'i1' });
    expect(ran.json.result.isError).toBe(false);
  });
  it('lists get_file marked as needing the grant', async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    // oxlint-disable-next-line typescript/no-explicit-any -- JSON-RPC answers are read loosely in tests
    const tools = ((await res.json()) as any).result.tools as {
      name: string;
      description: string;
      annotations: { readOnlyHint: boolean };
    }[];
    const t = tools.find((x) => x.name === 'get_file');
    expect(t?.description).toMatch(/Not allowed yet/);
    expect(t?.annotations.readOnlyHint).toBe(true);
  });
  it('sends an allowlisted image up to 1 MiB as image content, and refuses 1 byte more', async () => {
    const { call, grants } = await start();
    grants.grant('c1', 'get_file');
    const exact = Buffer.concat([PNG, Buffer.alloc(MCP_IMAGE_MAX_BYTES - PNG.length, 5)]);
    put('i1', 'big.png', 'image/png', exact);
    const r = (await call('get_file', { id: 'i1' })).json.result;
    expect(r.isError).toBe(false);
    expect(r.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(Buffer.from(r.content[1].data, 'base64').equals(exact)).toBe(true);
    expect(r.structuredContent).toMatchObject({
      name: 'big.png',
      size: exact.length,
      sha256: sha(exact),
    });
    put('i2', 'bigger.png', 'image/png', Buffer.concat([exact, Buffer.alloc(1)]));
    const over = (await call('get_file', { id: 'i2' })).json.result;
    expect(over.isError).toBe(true);
    expect(over.content).toHaveLength(1);
    expect(over.content[0].text).toMatch(/too large to send over this connection/);
    expect(over.content[0].text).toContain('bigger.png');
  });
  it('embeds any other file up to 256 KiB as a resource blob, never as an image', async () => {
    const { call, grants } = await start();
    grants.grant('c1', 'get_file');
    const exact = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(MCP_BLOB_MAX_BYTES - 5, 6)]);
    put('p1', 'doc.pdf', 'application/pdf', exact);
    const r = (await call('get_file', { id: 'p1' })).json.result;
    expect(r.content.map((c: { type: string }) => c.type)).toEqual(['text', 'resource']);
    expect(r.content[1].resource).toMatchObject({ mimeType: 'application/pdf' });
    expect(Buffer.from(r.content[1].resource.blob, 'base64').equals(exact)).toBe(true);
    put('p2', 'doc2.pdf', 'application/pdf', Buffer.concat([exact, Buffer.alloc(1)]));
    const over = (await call('get_file', { id: 'p2' })).json.result;
    expect(over.isError).toBe(true);
    expect(over.content[0].text).toMatch(/too large/);
    // an image above 256 KiB is fine as an image, a non-image of the same size is not
    put('p3', 'pic.png', 'image/png', Buffer.concat([PNG, Buffer.alloc(300 * KB)]));
    expect((await call('get_file', { id: 'p3' })).json.result.content[1].type).toBe('image');
    put('p4', 'x.html', 'text/html', Buffer.alloc(300 * KB));
    expect((await call('get_file', { id: 'p4' })).json.result.isError).toBe(true);
  });
  it('sends bytes that only claim to be an image as a plain blob, never as an image', async () => {
    const { call, grants } = await start();
    grants.grant('c1', 'get_file');
    put('q1', 'fake.png', 'image/png', Buffer.from('<svg onload="x()"/>'));
    const r = (await call('get_file', { id: 'q1' })).json.result;
    expect(r.content.map((c: { type: string }) => c.type)).toEqual(['text', 'resource']);
    expect(r.content[1].resource.mimeType).toBe('application/octet-stream');
    put('q2', 'big-fake.png', 'image/png', Buffer.alloc(300 * KB, 1));
    expect((await call('get_file', { id: 'q2' })).json.result.isError).toBe(true);
  });
  it('refuses an ungranted agent as not granted, whatever the size of its call', async () => {
    const { call, audit } = await start();
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(1536 * KB, 1)]);
    const r = await call('rename_note', { title: big.toString('base64') });
    expect(r.json.result.isError).toBe(true);
    expect(audit.rows.at(-1)?.code).toBe('not_granted');
  });
  it('takes a file as base64, refuses a lie, and keeps its bytes out of the audit', async () => {
    const { call, grants, audit } = await start();
    grants.grant('c1', 'set_avatar');
    const ok = await call('set_avatar', { file: png().toString('base64') });
    expect(ok.json.result.isError).toBe(false);
    expect(lastInput).toEqual({ type: 'image/png', size: png().length });
    const lie = await call('set_avatar', { file: Buffer.from('<svg/>').toString('base64') });
    expect(lie.json.result.isError).toBe(true);
    const junk = await call('set_avatar', { file: '***' });
    expect(junk.json.result.isError).toBe(true);
    const rows = audit.rows.filter((r) => r.action === 'set_avatar');
    expect(rows[0]?.input).toBe('{"file":"[redacted]"}');
  });
  it('reads a big file’s body, and still refuses an ordinary action above 1 MiB', async () => {
    const { call, grants, audit } = await start();
    grants.grant('c1', 'upload_big');
    grants.grant('c1', 'rename_note');
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(1536 * KB, 1)]);
    const ok = await call('upload_big', { file: big.toString('base64') });
    expect(ok.json.result.structuredContent).toEqual({ size: big.length });
    const refused = await call('rename_note', { title: 'x'.repeat(1536 * KB) });
    expect(refused.json.result.isError).toBe(true);
    expect(audit.rows.at(-1)?.code).toBe('body_too_large');
    // above the largest file action's size the route itself refuses
    const huge = await call('rename_note', { title: 'x'.repeat(3 * 1024 * KB) });
    expect(huge.status).toBe(413);
  });
});
