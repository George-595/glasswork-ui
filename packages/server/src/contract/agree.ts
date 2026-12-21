import { isDeepStrictEqual } from 'node:util';
import { isFileOutput } from '../actions/define.ts';
import type { ActionRoutes } from '../client/index.ts';
import { outputSchemaOf } from '../mcp/door.ts';
import type { McpToolDef } from '../mcp/protocol.ts';
import { type Schema, validate } from '../schema.ts';
import {
  actionRouteOf,
  assembleInput,
  type ContractAction,
  DEFAULT_GENERIC_DOOR,
  fileContentOf,
  fromDocSchema,
  type GenericDoor,
  type OpenApiDocument,
  replySchemaOf,
  successOf,
  templateOf,
} from './openapi.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null));
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(json(a), json(b));

interface Found {
  path: string;
  method: string;
  op: Obj;
}

export interface AgreeArgs {
  /** The top-role view of the actions (what the document was built from). */
  actions: readonly ContractAction[];
  document: OpenApiDocument;
  /** From a real `tools/list`. */
  tools: readonly McpToolDef[];
  assistantTools?: readonly { name: string; input_schema: object }[];
  /** `ACTION_ROUTES`. */
  routes: ActionRoutes;
  /** The door the document was built with (default: the template's). */
  genericDoor?: GenericDoor | false;
  /** The role the tools were listed at: actions ranked above it are expected to be missing from
      `tools`. Without it every agent-visible action is expected. */
  agentRoleCap?: { role: string; rank: Readonly<Record<string, number>> };
  /** The door has approval links, so `confirm` actions are listed like writes. */
  approvals?: boolean;
}

/** Throws one error listing every way the actions, the OpenAPI document, the MCP tools, the
    assistant's tools and the client's route table disagree (docs/CONTRACT.md 2e). */
export function assertContractAgrees(args: AgreeArgs): void {
  const problems: string[] = [];
  const door = args.genericDoor === undefined ? DEFAULT_GENERIC_DOOR : args.genericDoor;
  const byId = new Map<string, Found[]>();
  for (const [path, item] of Object.entries(args.document.paths)) {
    for (const [method, op] of Object.entries(item)) {
      const id = String(op.operationId);
      byId.set(id, [...(byId.get(id) ?? []), { path, method, op }]);
    }
  }
  const names = new Set(args.actions.map((a) => a.name));
  for (const [id, list] of byId) {
    if (list.some((f) => 'x-effect' in f.op) && !names.has(id)) {
      problems.push(`${id}: the document has an operation for an action that no longer exists`);
    }
  }

  for (const a of args.actions) {
    const list = byId.get(a.name) ?? [];
    if (list.length !== 1) {
      problems.push(
        `${a.name}: ${list.length === 0 ? 'no operation in the document' : 'two operations in the document'}`,
      );
      continue;
    }
    const found = list[0] as Found;
    const { op } = found;
    // where
    const wantPath = a.http?.path ?? `/api/actions/${a.name}`;
    const wantMethod = (a.http?.method ?? 'POST').toLowerCase();
    const want = templateOf(wantPath).template;
    if (found.path !== want || found.method !== wantMethod) {
      problems.push(
        `${a.name}: the document has ${found.method.toUpperCase()} ${found.path}, the action is ${wantMethod.toUpperCase()} ${want}`,
      );
    }
    // input
    const got = assembleInput(op);
    const props = Object.fromEntries(
      Object.entries(a.input.properties ?? {}).map(([k, v]) => [k, json(v)]),
    );
    const gotProps = Object.fromEntries(
      Object.entries(got.properties).map(([k, v]) => [k, fromDocSchema(v)]),
    );
    const wantRequired = [...(a.input.required ?? [])];
    if (got.file) {
      const field = got.file.field;
      const fileSchema = props[field] as Obj | undefined;
      delete props[field];
      const types = String(fileSchema?.contentMediaType ?? '')
        .split(',')
        .map((t) => t.trim())
        .toSorted();
      if (
        fileSchema === undefined ||
        fileSchema.maxBytes !== got.file.maxBytes ||
        !same(types, [...got.file.types].toSorted())
      ) {
        problems.push(`${a.name}: the raw body's file (size or types) differs from the input's`);
      }
      const i = wantRequired.indexOf(field);
      if (i >= 0) wantRequired.splice(i, 1);
    }
    if (got.whole ? !same(fromDocSchema(got.whole), a.input) : !same(gotProps, props)) {
      problems.push(`${a.name}: the document's input properties differ from the action's input`);
    }
    if (!same([...got.required].toSorted(), wantRequired.toSorted())) {
      problems.push(`${a.name}: the document's required inputs differ from the action's`);
    }
    // reply
    const ok = successOf(op);
    const status = String(a.http?.status ?? 200);
    const generic = op['x-door'] === 'generic';
    const expected = isFileOutput(a.output)
      ? { description: 'Success', content: fileContentOf(a.output) }
      : {
          description: 'Success',
          content: {
            'application/json': {
              schema:
                generic && door !== false ? json(door.response(a.output)) : replySchemaOf(a.output),
            },
          },
        };
    const expectedStatus = generic ? '200' : status;
    if (ok?.status !== expectedStatus || !same(ok.response, expected)) {
      problems.push(
        `${a.name}: the success reply in the document is not the envelope of its output`,
      );
    }
    // client route table
    const entry = args.routes[a.name];
    const route = actionRouteOf(found.path, found.method, op);
    if (entry === undefined) problems.push(`${a.name}: no entry in the client's route table`);
    else if (!same(entry, route)) {
      problems.push(
        `${a.name}: the client's route table says ${JSON.stringify(entry)}, the document says ${JSON.stringify(route)}`,
      );
    }
  }
  for (const name of Object.keys(args.routes)) {
    if (!names.has(name)) problems.push(`${name}: in the client's route table but not an action`);
  }

  // MCP tools
  const rank = args.agentRoleCap?.rank;
  const capRank = rank && args.agentRoleCap ? rank[args.agentRoleCap.role] : undefined;
  const expectedTools = args.actions.filter(
    (a) =>
      a.agent &&
      !a.sensitive &&
      (args.approvals === true || !a.confirm) &&
      (capRank === undefined || (rank?.[a.role] ?? Number.POSITIVE_INFINITY) <= capRank),
  );
  const toolByName = new Map(args.tools.map((t) => [t.name, t]));
  for (const a of expectedTools) {
    const t = toolByName.get(a.name);
    if (!t) {
      problems.push(`${a.name}: an agent may use it but the MCP door lists no tool`);
      continue;
    }
    if (!same(t.inputSchema, a.input)) {
      problems.push(`${a.name}: the MCP tool's inputSchema differs from the action's input`);
    }
    if (!same(t.outputSchema, outputSchemaOf(a))) {
      problems.push(
        `${a.name}: the MCP tool's outputSchema is not the form of the action's output`,
      );
    }
  }
  const expectedNames = new Set(expectedTools.map((a) => a.name));
  for (const t of args.tools) {
    if (!expectedNames.has(t.name)) {
      const a = args.actions.find((x) => x.name === t.name);
      problems.push(
        a
          ? `${t.name}: the MCP door lists a tool for an action an agent may not use (sensitive, confirm, agent: false or above the role cap)`
          : `${t.name}: the MCP door lists a tool that is not an action`,
      );
    }
  }
  // assistant tools
  for (const t of args.assistantTools ?? []) {
    const a = args.actions.find((x) => x.name === t.name);
    if (!a) problems.push(`${t.name}: the assistant offers a tool that is not an action`);
    else if (!same(t.input_schema, a.input)) {
      problems.push(`${t.name}: the assistant's input_schema differs from the action's input`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `The contract does not agree with itself:\n${problems.map((p) => `  ${p}`).join('\n')}`,
    );
  }
}

/* ----------------------------------------------------- responses match */

function resolveRef(doc: OpenApiDocument, v: unknown): unknown {
  let cur = v;
  for (let i = 0; i < 5 && isObj(cur) && typeof cur.$ref === 'string'; i++) {
    let node: unknown = doc;
    for (const part of cur.$ref.replace(/^#\//, '').split('/')) {
      node = isObj(node) ? node[part] : undefined;
    }
    cur = node;
  }
  return cur;
}

/** The operation whose path template fits a concrete path; a literal path beats a templated one. */
function findOperation(doc: OpenApiDocument, method: string, path: string): Obj | undefined {
  const segs = path.split('/');
  const candidates: { op: Obj; params: number }[] = [];
  for (const [template, item] of Object.entries(doc.paths)) {
    const op = item[method.toLowerCase()];
    if (!op) continue;
    const t = template.split('/');
    let params = 0;
    let fits = true;
    for (let i = 0; i < t.length && fits; i++) {
      const part = t[i] ?? '';
      if (/^\{.+\}$/.test(part)) {
        params++;
        const name = part.slice(1, -1);
        const splat =
          Array.isArray(op.parameters) &&
          (op.parameters as Obj[]).some((p) => p.name === name && p['x-splat'] === true);
        if (splat) {
          fits = segs.length > i;
          i = t.length;
        } else fits = segs[i] !== undefined && segs[i] !== '';
      } else fits = segs[i] === part;
      if (fits && i === t.length - 1 && segs.length !== t.length) fits = false;
    }
    if (fits) candidates.push({ op, params });
  }
  candidates.sort((a, b) => a.params - b.params);
  return candidates[0]?.op;
}

/** Throws unless `body` is what the document says `method path` answers with `status`. Finds the
    operation by the concrete path (`/api/notes/n1`), reads its schema for that status (the
    `default` response when the status is not listed) and checks the body against it. A response
    that declares no schema passes. */
export function assertResponseMatches(
  doc: OpenApiDocument,
  method: string,
  path: string,
  status: number,
  body: unknown,
): void {
  const op = findOperation(doc, method, path.split('?')[0] ?? path);
  if (!op) throw new Error(`The document has no operation for ${method.toUpperCase()} ${path}`);
  const responses = isObj(op.responses) ? op.responses : {};
  const response = resolveRef(doc, responses[String(status)] ?? responses.default);
  if (!isObj(response)) {
    throw new Error(`${method.toUpperCase()} ${path}: the document lists no ${status} response`);
  }
  const content = isObj(response.content) ? response.content : {};
  const entry = content['application/json'];
  const raw = isObj(entry) ? resolveRef(doc, entry.schema) : undefined;
  if (!isObj(raw)) return;
  const result = validate(fromDocSchema(raw) as Schema, body);
  if (!result.ok) {
    throw new Error(
      `${method.toUpperCase()} ${path} ${status}: the body does not match the document (${result.error})`,
    );
  }
}
