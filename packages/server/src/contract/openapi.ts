import { createHash } from 'node:crypto';
import {
  type Action,
  type FileOutput,
  isFileOutput,
  type OutputSpec,
  outputFormOf,
} from '../actions/define.ts';
import type { ActionRoute } from '../client/index.ts';
import type { ApiErrorBody } from '../http/json.ts';
import type { Route } from '../http/types.ts';
import {
  type FileSchema,
  fileFieldsOf,
  fileTypesOf,
  type ObjectSchema,
  type Schema,
} from '../schema.ts';

/* One OpenAPI 3.1.1 document from the actions (docs/CONTRACT.md 2a). Our schema is JSON Schema
   2020-12 with two marks, so a schema is copied almost as it is: `maxBytes` is written
   `x-maxBytes` (a bare `maxBytes` is not allowed by the spec), and `date-time` already carries its
   own `pattern` (schema.ts `dateTime()`). The build is pure: the same actions give the same bytes,
   no host, no date. */

type Obj = Record<string, unknown>;

/** The fields the builder reads: a package `Action`, or another app's read-only view of one. */
export type ContractAction = Pick<
  Action,
  | 'name'
  | 'title'
  | 'description'
  | 'effect'
  | 'role'
  | 'confirm'
  | 'destructive'
  | 'idempotent'
  | 'sensitive'
  | 'agent'
  | 'http'
  | 'input'
  | 'output'
>;

/** The door for actions with no `http` binding: one URL per action, a wrapped body and a
    wrapped reply. `request` must carry the action's input in a property named `input`. */
export interface GenericDoor {
  /** The router's pattern, dropped from the document when a route has it (default
      `/api/actions/:name`). */
  path: string;
  request(input: ObjectSchema): ObjectSchema;
  response(output: OutputSpec | undefined): Schema;
}

/** The template's door: `POST /api/actions/:name { input }` answers `{ ok, result, summary?,
    visual? }`, where `result` is what `run` returned. */
export const DEFAULT_GENERIC_DOOR: GenericDoor = {
  path: '/api/actions/:name',
  request: (input) => ({
    type: 'object',
    properties: { input },
    additionalProperties: false,
  }),
  response: (output) => {
    const result: Schema | undefined =
      output === undefined || isFileOutput(output) ? undefined : output;
    return {
      type: 'object',
      properties: {
        ok: { type: 'boolean', const: true },
        ...(result ? { result } : {}),
        summary: { type: 'string' },
        visual: { type: 'object' },
      },
      required: result ? ['ok', 'result'] : ['ok'],
    };
  },
};

export interface OpenApiOptions {
  title: string;
  actions: readonly ContractAction[];
  /** The non-action routes to describe (action-backed routes are found and skipped). */
  routes?: readonly Route[];
  /** Every action the app has, when `actions` is one caller's share: a route bound to any of
      them is skipped too, so an action above the caller's role never shows as a plain route. */
  allActions?: readonly ContractAction[];
  /** The generic door for actions with no `http` binding. Default: the template's
      `POST /api/actions/:name`. `false`: an unbound action is `POST /api/actions/<name>` with the
      input as the body and the reply of its output form. */
  genericDoor?: GenericDoor | false;
  security: {
    /** The session cookie's name. */
    sessionCookie: string;
    /** When set, the MCP endpoint is described with this OAuth sign-in. */
    agentOAuth?: { authorize: string; token: string; scope: string };
    /** Default `/api/mcp`. */
    mcpPath?: string;
  };
}

export type OpenApiDocument = {
  openapi: '3.1.1';
  info: { title: string; version: string; description: string };
  servers: { url: string }[];
  paths: Record<string, Record<string, Obj>>;
  components: { schemas: Obj; responses: Obj; securitySchemes: Obj };
  security: Obj[];
  tags: { name: string; description: string }[];
};

/** The body every failed request answers with, as a schema (`ApiErrorBody`). */
export const API_ERROR_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', const: false },
    error: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        errorId: { type: 'string' },
        details: { type: 'object' },
      },
      required: ['code', 'message'],
    },
  },
  required: ['ok', 'error'],
} as const satisfies ObjectSchema;

/** Compile-time proof that the schema above names what `ApiErrorBody` has. */
export type _ApiErrorKeys = keyof ApiErrorBody extends 'ok' | 'error' ? true : never;

const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;
const JSON_TYPE = 'application/json';
const OCTET = 'application/octet-stream';

const DESCRIPTION =
  'Generated from the app’s actions by @apps/server/contract; do not edit it by hand. ' +
  'A POST, PUT, PATCH or DELETE must carry an Origin header the server allows (the router’s ' +
  'cross-site check). A failed request answers with the ApiError body.';

const ERRORS: Record<string, { status: string; description: string }> = {
  BadRequest: { status: '400', description: 'The input is not valid.' },
  Unauthenticated: { status: '401', description: 'Not signed in.' },
  Forbidden: { status: '403', description: 'Not allowed.' },
  NotFound: {
    status: '404',
    description: 'There is no such thing, or the caller’s role is too low (the same answer).',
  },
  TooLarge: { status: '413', description: 'The body is larger than this operation takes.' },
  Unsupported: { status: '415', description: 'The media type is not one this operation takes.' },
  RateLimited: { status: '429', description: 'Too many requests; slow down.' },
};

/* ---------------------------------------------------------------- schemas */

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Renames one schema keyword everywhere a schema can hold it, keeping the order of the keys. A
    property that happens to be called `maxBytes` is a property, not the keyword, so this walks
    schemas, not every key. */
function renameKeyword(s: unknown, from: string, to: string): unknown {
  if (!isObj(s)) return s;
  const out: Obj = {};
  for (const [k, v] of Object.entries(s)) {
    const key = k === from ? to : k;
    if (k === 'properties' && isObj(v)) {
      out[key] = Object.fromEntries(
        Object.entries(v).map(([name, sub]) => [name, renameKeyword(sub, from, to)]),
      );
    } else if (k === 'items') out[key] = renameKeyword(v, from, to);
    else if ((k === 'anyOf' || k === 'oneOf') && Array.isArray(v)) {
      out[key] = v.map((sub) => renameKeyword(sub, from, to));
    } else out[key] = v;
  }
  return out;
}

/** Our schema as the document writes it (`maxBytes` becomes `x-maxBytes`). */
export const toDocSchema = (s: Schema | Obj): Obj =>
  renameKeyword(s, 'maxBytes', 'x-maxBytes') as Obj;
/** The document's schema as ours (`x-maxBytes` back to `maxBytes`). */
export const fromDocSchema = (s: Obj): Obj => renameKeyword(s, 'x-maxBytes', 'maxBytes') as Obj;

const OK_TRUE: Obj = { type: 'boolean', const: true };

/** An object branch with the reply's own `ok: true` added. */
function withOk(branch: ObjectSchema): Obj {
  const doc = toDocSchema(branch);
  const properties = isObj(doc.properties) ? doc.properties : {};
  const required = Array.isArray(doc.required) ? (doc.required as string[]) : [];
  const out: Obj = {};
  for (const [k, v] of Object.entries(doc)) if (k !== 'properties' && k !== 'required') out[k] = v;
  out.properties = { ...properties, ok: OK_TRUE };
  out.required = [...required, 'ok'];
  return out;
}

function envelopeOfObjectForm(s: Schema): Obj {
  if ('anyOf' in s) {
    return {
      ...(s.description === undefined ? {} : { description: s.description }),
      anyOf: s.anyOf.map(envelopeOfObjectForm),
    };
  }
  return withOk(s as ObjectSchema);
}

/** The JSON body of a success reply by the output's form (docs/CONTRACT.md 1b). */
export function replySchemaOf(output: OutputSpec | undefined): Obj {
  const form = outputFormOf(output);
  if (output === undefined || form === 'none') {
    return { type: 'object', properties: { ok: OK_TRUE }, required: ['ok'] };
  }
  if (isFileOutput(output)) throw new Error('a file output has no JSON reply');
  if (form === 'object') return envelopeOfObjectForm(output);
  return {
    type: 'object',
    properties: { ok: OK_TRUE, result: toDocSchema(output) },
    required: ['ok', 'result'],
  };
}

export function fileContentOf(output: FileOutput): Obj {
  const types = output.types && output.types.length > 0 ? output.types : [OCTET];
  return Object.fromEntries(
    types.map((t) => [t, { schema: { type: 'string', format: 'binary' } }]),
  );
}

/* ------------------------------------------------------------------ paths */

const PARAM = /[:*]([A-Za-z0-9_]+)/g;

/** `/api/notes/:id/*rest` as `/api/notes/{id}/{rest}`, with the names of the splat segments. */
export function templateOf(path: string): { template: string; splats: string[] } {
  const splats: string[] = [];
  const template = path.replace(PARAM, (whole, name: string) => {
    if (whole.startsWith('*')) splats.push(name);
    return `{${name}}`;
  });
  return { template, splats };
}

/** The router's `:name` and `*name` form of a document path, given its splat parameters. */
export function routerPathOf(template: string, splats: readonly string[]): string {
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (_w, name: string) =>
    splats.includes(name) ? `*${name}` : `:${name}`,
  );
}

const paramNames = (path: string): string[] => [...path.matchAll(PARAM)].map((m) => m[1] ?? '');

const keyOf = (method: string, path: string): string =>
  `${method.toUpperCase()} ${path.replace(PARAM, ':')}`;

const tagOf = (path: string): string => {
  const m = /^\/api\/([^/]+)/.exec(path);
  return m?.[1] && !m[1].startsWith(':') && !m[1].startsWith('*') ? m[1] : 'api';
};

/* ------------------------------------------------------------- operations */

interface Built {
  path: string;
  method: string;
  op: Obj;
}

const errorRef = (name: string): Obj => ({ $ref: `#/components/responses/${name}` });

function pathParameters(path: string, schemaOf: (name: string) => Obj): Obj[] {
  const splats = new Set(templateOf(path).splats);
  return paramNames(path).map((name) => ({
    name,
    in: 'path',
    required: true,
    schema: schemaOf(name),
    ...(splats.has(name) ? { 'x-splat': true } : {}),
  }));
}

/** The input without the properties that live in the path. */
function withoutPath(input: ObjectSchema, names: ReadonlySet<string>): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(toDocSchema(input))) {
    if (k === 'properties' && isObj(v)) {
      out.properties = Object.fromEntries(Object.entries(v).filter(([n]) => !names.has(n)));
    } else if (k === 'required' && Array.isArray(v)) {
      const rest = (v as string[]).filter((n) => !names.has(n));
      if (rest.length > 0) out.required = rest;
    } else out[k] = v;
  }
  return out;
}

function actionOperation(a: ContractAction, door: GenericDoor | false, used: Set<string>): Built {
  const bound = a.http !== undefined;
  const path = a.http?.path ?? `/api/actions/${a.name}`;
  const method = (a.http?.method ?? 'POST').toLowerCase();
  const names = paramNames(path);
  const nameSet = new Set(names);
  const props = a.input.properties ?? {};
  const required = new Set(a.input.required ?? []);
  const op: Obj = {
    operationId: a.name,
    summary: a.title,
    description: a.description,
    tags: [bound ? tagOf(path) : 'actions'],
    'x-effect': a.effect,
    'x-role': a.role,
    'x-sensitive': a.sensitive,
    'x-agent': a.agent,
    'x-confirm': a.confirm,
    'x-destructive': a.destructive,
    'x-idempotent': a.idempotent,
  };
  const parameters: Obj[] = pathParameters(path, (n) =>
    toDocSchema(props[n] ?? { type: 'string' }),
  );
  const responses: Obj = {};
  let status = String(a.http?.status ?? 200);
  const fileOut = isFileOutput(a.output);

  if (!bound && door !== false) {
    op['x-door'] = 'generic';
    op.requestBody = {
      content: { [JSON_TYPE]: { schema: toDocSchema(door.request(a.input)) } },
    };
    status = '200';
    responses[status] = {
      description: 'Success',
      content: { [JSON_TYPE]: { schema: toDocSchema(door.response(a.output)) } },
    };
  } else {
    if (method === 'get' || method === 'delete') {
      for (const [name, schema] of Object.entries(props)) {
        if (nameSet.has(name)) continue;
        parameters.push({
          name,
          in: 'query',
          required: required.has(name),
          ...('type' in schema && schema.type === 'array' ? { style: 'form', explode: true } : {}),
          schema: toDocSchema(schema),
        });
      }
    } else if (a.http?.body === 'raw') {
      const [field, schema] = fileFieldsOf(a.input)[0] ?? [];
      const file = schema as FileSchema;
      op.requestBody = {
        required: true,
        ...(file.description === undefined ? {} : { description: file.description }),
        'x-file-field': field,
        'x-maxBytes': file.maxBytes,
        content: Object.fromEntries(fileTypesOf(file).map((t) => [t, {}])),
      };
    } else {
      op.requestBody = {
        ...(withoutPath(a.input, nameSet).required ? { required: true } : {}),
        content: { [JSON_TYPE]: { schema: withoutPath(a.input, nameSet) } },
      };
    }
    responses[status] = {
      description: 'Success',
      content: fileOut
        ? fileContentOf(a.output as FileOutput)
        : { [JSON_TYPE]: { schema: replySchemaOf(a.output) } },
    };
  }
  if (parameters.length > 0) op.parameters = parameters;
  const refs = ['BadRequest', 'Unauthenticated', 'NotFound'];
  if (a.http?.body === 'raw') refs.push('TooLarge', 'Unsupported');
  const order = ['BadRequest', 'Unauthenticated', 'NotFound', 'TooLarge', 'Unsupported'];
  for (const name of order.filter((n) => refs.includes(n))) {
    responses[ERRORS[name]?.status ?? name] = errorRef(name);
    used.add(name);
  }
  responses.default = {
    description: 'Any other failure, in the ApiError body.',
    content: { [JSON_TYPE]: { schema: { $ref: '#/components/schemas/ApiError' } } },
  };
  op.responses = responses;
  return { path, method, op };
}

/** Words of a path for an operationId: `/api/notifications/:id/read` → `notifications_by_id_read`. */
function pathWords(path: string): string {
  return path
    .replace(/^\/api\//, '')
    .split('/')
    .filter((s) => s !== '')
    .map((s) => (s.startsWith(':') ? `by_${s.slice(1)}` : s.startsWith('*') ? s.slice(1) : s))
    .join('_')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const ROUTE_ID = (route: Pick<Route, 'method' | 'path'>): string =>
  `${route.method.toLowerCase()}_${pathWords(route.path)}`;

function routeOperation(route: Route, used: Set<string>): Built {
  const method = route.method.toLowerCase();
  const op: Obj = {
    operationId: ROUTE_ID(route),
    summary: route.summary ?? `${route.method} ${route.path}`,
    tags: [tagOf(route.path)],
    'x-agent': false,
  };
  const parameters = pathParameters(route.path, () => ({ type: 'string' }));
  if (parameters.length > 0) op.parameters = parameters;
  const refs: string[] = [];
  const input = route.input;
  if (input && 'json' in input) {
    op.requestBody = {
      required: true,
      content: { [JSON_TYPE]: { schema: toDocSchema(input.json) } },
    };
    refs.push('BadRequest');
  } else if (input && 'custom' in input) {
    op.requestBody = { description: input.custom, content: { '*/*': {} } };
  }
  if (route.auth === 'public') op.security = [];
  else {
    refs.push('Unauthenticated');
    if (route.auth !== 'user') refs.push('Forbidden');
  }
  const responses: Obj = {
    '200': {
      description: 'Success',
      ...(route.output ? { content: { [JSON_TYPE]: { schema: toDocSchema(route.output) } } } : {}),
    },
  };
  for (const name of ['BadRequest', 'Unauthenticated', 'Forbidden']) {
    if (!refs.includes(name)) continue;
    responses[ERRORS[name]?.status ?? name] = errorRef(name);
    used.add(name);
  }
  if (refs.length === 0) {
    responses['4XX'] = {
      description:
        'Any client error (a wrong method, a refused Origin, a rate limit), in the ApiError body.',
      content: { [JSON_TYPE]: { schema: { $ref: '#/components/schemas/ApiError' } } },
    };
  }
  responses.default = {
    description: 'Any other failure, in the ApiError body.',
    content: { [JSON_TYPE]: { schema: { $ref: '#/components/schemas/ApiError' } } },
  };
  op.responses = responses;
  return { path: route.path, method, op };
}

function mcpOperation(path: string, scope: string, used: Set<string>): Built {
  for (const n of ['Unauthenticated', 'Forbidden', 'RateLimited']) used.add(n);
  return {
    path,
    method: 'post',
    op: {
      operationId: `post_${pathWords(path)}`,
      summary: 'MCP endpoint (JSON-RPC 2.0)',
      description:
        'The Model Context Protocol door for agents: JSON-RPC 2.0 over POST, signed in with a bearer token. Every action an agent may use is a tool here (tools/list); the request and reply are defined by the MCP specification.',
      tags: [tagOf(path)],
      'x-mcp': true,
      'x-agent': false,
      security: [{ agentOAuth: [scope] }],
      requestBody: {
        required: true,
        description: 'A JSON-RPC 2.0 request, see MCP.',
        content: { [JSON_TYPE]: { schema: { type: 'object' } } },
      },
      responses: {
        '200': {
          description: 'A JSON-RPC 2.0 reply, see MCP.',
          content: { [JSON_TYPE]: { schema: { type: 'object' } } },
        },
        '401': errorRef('Unauthenticated'),
        '403': errorRef('Forbidden'),
        '429': errorRef('RateLimited'),
        default: {
          description: 'Any other failure, in the ApiError body.',
          content: { [JSON_TYPE]: { schema: { $ref: '#/components/schemas/ApiError' } } },
        },
      },
    },
  };
}

/* --------------------------------------------------------------- the build */

/** The first 12 hex of the SHA-256 of the document without `info`: it moves exactly when the
    contract does. */
function versionOf(doc: Omit<OpenApiDocument, 'info'>): string {
  return createHash('sha256').update(JSON.stringify(doc)).digest('hex').slice(0, 12);
}

export function buildOpenApi(options: OpenApiOptions): OpenApiDocument {
  const door = options.genericDoor === undefined ? DEFAULT_GENERIC_DOOR : options.genericDoor;
  const used = new Set<string>();
  const built: Built[] = [];
  const bound = new Set<string>();
  for (const a of options.actions) {
    if (a.http) bound.add(keyOf(a.http.method, a.http.path));
    built.push(actionOperation(a, door, used));
  }
  for (const a of options.allActions ?? [])
    if (a.http) bound.add(keyOf(a.http.method, a.http.path));
  const { agentOAuth } = options.security;
  const mcpPath = options.security.mcpPath ?? '/api/mcp';
  for (const route of options.routes ?? []) {
    if (!route.path.startsWith('/api/')) continue;
    const key = keyOf(route.method, route.path);
    if (bound.has(key)) continue;
    if (door !== false && route.method === 'POST' && route.path === door.path) continue;
    if (agentOAuth && route.path === mcpPath) continue;
    built.push(routeOperation(route, used));
  }
  if (agentOAuth) built.push(mcpOperation(mcpPath, agentOAuth.scope, used));

  const ids = new Set<string>();
  const paths: Record<string, Record<string, Obj>> = {};
  const tags = new Set<string>();
  for (const { path, method, op } of built) {
    const id = String(op.operationId);
    if (ids.has(id)) throw new Error(`The operationId "${id}" is used twice`);
    ids.add(id);
    const { template } = templateOf(path);
    const item = paths[template] ?? {};
    paths[template] = item;
    if (item[method]) throw new Error(`${method.toUpperCase()} ${template} is described twice`);
    item[method] = op;
    for (const t of op.tags as string[]) tags.add(t);
  }
  const sorted: Record<string, Record<string, Obj>> = {};
  for (const p of Object.keys(paths).toSorted()) {
    const item = paths[p] ?? {};
    sorted[p] = Object.fromEntries(METHODS.filter((m) => item[m]).map((m) => [m, item[m] as Obj]));
  }

  const securitySchemes: Obj = {
    session: { type: 'apiKey', in: 'cookie', name: options.security.sessionCookie },
    ...(agentOAuth
      ? {
          agentOAuth: {
            type: 'oauth2',
            flows: {
              authorizationCode: {
                authorizationUrl: agentOAuth.authorize,
                tokenUrl: agentOAuth.token,
                scopes: { [agentOAuth.scope]: 'Act as the signed-in person over MCP.' },
              },
            },
          },
        }
      : {}),
  };
  const responses: Obj = {};
  for (const [name, { description }] of Object.entries(ERRORS)) {
    if (!used.has(name)) continue;
    responses[name] = {
      description,
      content: { [JSON_TYPE]: { schema: { $ref: '#/components/schemas/ApiError' } } },
    };
  }
  const body = {
    openapi: '3.1.1' as const,
    servers: [{ url: '/' }],
    paths: sorted,
    components: { schemas: { ApiError: API_ERROR_SCHEMA }, responses, securitySchemes },
    security: [{ session: [] }],
    tags: [...tags]
      .toSorted()
      .map((name) => ({ name, description: `Operations under /api/${name}.` })),
  };
  return {
    openapi: body.openapi,
    info: { title: options.title, version: versionOf(body), description: DESCRIPTION },
    servers: body.servers,
    paths: body.paths,
    components: body.components,
    security: body.security,
    tags: body.tags,
  };
}

/** The document as the committed `openapi.json`: stable key order, two-space indent, newline. */
export const serializeOpenApi = (doc: OpenApiDocument): string =>
  `${JSON.stringify(doc, null, 2)}\n`;

/* ----------------------------------------- reading an operation back (agree, types) */

export interface AssembledInput {
  /** The input's properties as the document writes them (`x-maxBytes`). */
  properties: Record<string, Obj>;
  required: string[];
  /** The whole input schema, when the document carries it whole (the generic door). */
  whole?: Obj;
  /** The body schema refuses fields it does not name. */
  closed?: boolean;
  /** A raw body: the file field and what the operation says about it. */
  file?: { field: string; maxBytes: number; types: string[] };
}

/** An operation's path, query and body put back together as the action's input. */
export function assembleInput(op: Obj): AssembledInput {
  const properties: Record<string, Obj> = {};
  const required = new Set<string>();
  const parameters = Array.isArray(op.parameters) ? (op.parameters as Obj[]) : [];
  for (const p of parameters) {
    const name = String(p.name);
    properties[name] = (p.schema as Obj | undefined) ?? {};
    if (p.required === true) required.add(name);
  }
  const body = isObj(op.requestBody) ? op.requestBody : undefined;
  const out: AssembledInput = { properties, required: [] };
  if (body) {
    const content = isObj(body.content) ? body.content : {};
    if (typeof body['x-file-field'] === 'string') {
      out.file = {
        field: body['x-file-field'],
        maxBytes: Number(body['x-maxBytes']),
        types: Object.keys(content).filter((t) => t !== OCTET),
      };
    } else {
      const json = content[JSON_TYPE];
      const schema = isObj(json) && isObj(json.schema) ? json.schema : undefined;
      if (schema && op['x-door'] === 'generic') {
        const inner = isObj(schema.properties) ? schema.properties.input : undefined;
        if (isObj(inner)) {
          out.whole = inner;
          if (inner.additionalProperties === false) out.closed = true;
          const innerProps = isObj(inner.properties) ? inner.properties : {};
          for (const [n, s] of Object.entries(innerProps)) properties[n] = s as Obj;
          for (const n of (inner.required as string[] | undefined) ?? []) required.add(n);
        }
      } else if (schema) {
        if (schema.additionalProperties === false) out.closed = true;
        const bodyProps = isObj(schema.properties) ? schema.properties : {};
        for (const [n, s] of Object.entries(bodyProps)) properties[n] = s as Obj;
        for (const n of (schema.required as string[] | undefined) ?? []) required.add(n);
      }
    }
  }
  out.required = [...required];
  return out;
}

/** The success status and body schema of an operation: the first 2xx response. */
export function successOf(op: Obj): { status: string; response: Obj } | undefined {
  const responses = isObj(op.responses) ? op.responses : {};
  const status = Object.keys(responses).find((s) => /^2\d\d$/.test(s));
  return status === undefined ? undefined : { status, response: responses[status] as Obj };
}

/** What the page's client needs to call an operation (`ACTION_ROUTES`' entry). */
export function actionRouteOf(path: string, method: string, op: Obj): ActionRoute {
  const parameters = Array.isArray(op.parameters) ? (op.parameters as Obj[]) : [];
  const splats = parameters.filter((p) => p['x-splat'] === true).map((p) => String(p.name));
  const body = isObj(op.requestBody) ? op.requestBody : undefined;
  const file = body && typeof body['x-file-field'] === 'string' ? body['x-file-field'] : undefined;
  const m = method.toUpperCase() as ActionRoute['method'];
  const kind: ActionRoute['body'] =
    file !== undefined
      ? 'raw'
      : op['x-door'] === 'generic'
        ? 'input'
        : m === 'GET' || m === 'DELETE'
          ? 'query'
          : 'json';
  const success = successOf(op);
  const content = success && isObj(success.response.content) ? success.response.content : {};
  const returnsFile = Object.keys(content).some((t) => t !== JSON_TYPE);
  return {
    method: m,
    path: routerPathOf(path, splats),
    body: kind,
    ...(file === undefined ? {} : { file }),
    ...(returnsFile ? { returns: 'file' as const } : {}),
  };
}
