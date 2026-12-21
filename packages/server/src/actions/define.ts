import { type FileResult, isFileResult } from '../http/file.ts';
import type { Principal } from '../http/types.ts';
import type { AppRole, AppVisual } from '../register.ts';
import {
  DATE_TIME_PATTERN,
  fileFieldsOf,
  type Infer,
  type ObjectSchema,
  type Schema,
} from '../schema.ts';

/* An action is one thing a person can do in the app, defined once (docs/AGENT-ACCESS.md). The
   same definition is reached three ways, all through `ActionRegistry.run`, so each gets the
   same input check, role check and code:

     a page      POST /api/actions/:name, or the action's own REST route (`http`)
     the app's   assistant, as a tool
     an agent    over MCP, as the signed-in person it acts for

   effect     read    looks something up.
              visual  draws something for the person (a chart, a table); the model is told
                      what was shown.
              write   changes data. Agents may run a write only once the person grants it.
   role       the least role that may run it; the app ranks its roles (`roleRank`).
   sensitive  never run by an agent, granted or not: anything that returns a credential or a
              sign-in link, or could take over the account or widen access. Reads included.
   agent      false: not offered to agents at all (managing agent access itself).
   grant      'always': a read that an agent may run only once the person grants it, like a
              write (a file the person stored). Default: reads need none. */

export type ActionEffect = 'read' | 'visual' | 'write';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Who is calling: the person themself (a page, the app's own assistant), or an agent acting
    for them over MCP. */
export type Actor =
  | { kind: 'person' }
  | { kind: 'agent'; connectionId: string; clientName: string };

export interface ActionContext {
  user: Principal;
  /** The caller's address, for the audit log. */
  ip: string;
  now: Date;
  actor: Actor;
  /** The session cookie's value, when a page called (an action about "this session" needs it:
      "sign out my other sessions"). Never set for an agent. */
  sessionToken?: string;
  signal?: AbortSignal;
}

/** What a run gives back: the output, and how a chat shows it. */
export interface ActionOutcome {
  result: unknown;
  /** One short line for the tool chip ("12 transactions"). */
  summary?: string;
  /** Drawn in the app's chat. */
  visual?: AppVisual;
  /** What a model is told (default: the result as JSON). */
  forModel?: string;
}

/** The REST route an action also answers. Path `:name` segments and, for GET and DELETE, the
    query string fill the input; other methods read a JSON body. The reply is
    `{ ...result, ok: true }` (or `{ ok: true, result }` when the result is not an object; see
    `outputFormOf`). */
export interface HttpBinding {
  method: HttpMethod;
  path: string;
  /** Success status; default 200. */
  status?: number;
  /** 'raw': the request body is the bytes of the action's one file field (Content-Type is the
      claim, checked against the bytes), so a page sends the file without base64. */
  body?: 'raw';
  /** Largest JSON body, in bytes; default the routes' option (64 KiB). Keep it small. */
  bodyLimitBytes?: number;
}

/** A file reply (`sendFile` on a page, an image or an embedded resource over MCP). `types`, when
    given, are the media types `run` may return. */
export interface FileOutput {
  readonly kind: 'file';
  readonly types?: readonly string[];
}
export const fileOutput = (types?: readonly string[]): FileOutput => ({
  kind: 'file',
  ...(types ? { types } : {}),
});
/** What `run` returns: a schema, or a file. */
export type OutputSpec = Schema | FileOutput;

export const isFileOutput = (o: OutputSpec | undefined): o is FileOutput =>
  o !== undefined && 'kind' in o && o.kind === 'file';

/* The reply envelope is decided by the output's form, fixed when the action is defined
   (docs/CONTRACT.md 1b):
     object  an object schema, or an `anyOf` whose every branch is one: the web reply is
             `{ ...result, ok: true }`, MCP `structuredContent` is the result
     value   anything else (string, number, boolean, array, null, `anyOf` of non-objects):
             `{ ok: true, result }` and `{ result }`
     file    the file itself
     none    no output declared: chosen by the value, as before */
export type OutputForm = 'object' | 'value' | 'file' | 'none';

/** 'object', 'value' or 'mixed' (an `anyOf` with both kinds of branch, which `defineAction` refuses). */
function schemaForm(s: Schema): 'object' | 'value' | 'mixed' {
  if ('anyOf' in s) {
    const forms = new Set(s.anyOf.map(schemaForm));
    if (forms.has('mixed') || (forms.has('object') && forms.has('value'))) return 'mixed';
    return forms.has('object') ? 'object' : 'value';
  }
  return s.type === 'object' ? 'object' : 'value';
}

/** The form of an action's output. Throws for a mixed `anyOf`. */
export function outputFormOf(output: OutputSpec | undefined): OutputForm {
  if (output === undefined) return 'none';
  if (isFileOutput(output)) return 'file';
  const form = schemaForm(output);
  if (form === 'mixed') {
    throw new Error(
      'an output anyOf mixes object and non-object branches (return an object with a nullable field instead)',
    );
  }
  return form;
}

/** The object branches of an object-form output. */
function objectBranches(s: Schema): ObjectSchema[] {
  if ('anyOf' in s) return s.anyOf.flatMap(objectBranches);
  return s.type === 'object' ? [s] : [];
}

/** Every `date-time` string schema anywhere inside `s` that lacks the exact pattern. */
function badDateTime(s: Schema): boolean {
  if ('anyOf' in s) return s.anyOf.some(badDateTime);
  switch (s.type) {
    case 'string':
      return s.format === 'date-time' && s.pattern !== DATE_TIME_PATTERN;
    case 'array':
      return badDateTime(s.items);
    case 'object':
      return (
        Object.values(s.properties ?? {}).some(badDateTime) || (s.oneOf ?? []).some(badDateTime)
      );
    default:
      return false;
  }
}

/** Why a query string cannot carry an input property of this schema, or undefined when it can.
    A query string has no null and cannot say which branch of an `anyOf` a value is, and
    `fromQuery` reads each value by `schema.type`; refusing at define time is chosen over a
    guess at a branch, which would be a silent bug. */
export function queryFieldProblem(schema: Schema): string | undefined {
  if ('anyOf' in schema) return 'an anyOf';
  switch (schema.type) {
    case 'object':
      return 'an object';
    case 'null':
      return 'null';
    case 'array': {
      const inner = queryFieldProblem(schema.items);
      const plural: Record<string, string> = {
        'an object': 'objects',
        'an anyOf': 'anyOf values',
        null: 'nulls',
      };
      return inner === undefined ? undefined : `a list of ${plural[inner] ?? inner}`;
    }
    default:
      return undefined;
  }
}

export interface ApprovalText {
  title: string;
  details: { term: string; detail: string }[];
}

export interface ActionDef<S extends ObjectSchema, O> {
  name: string;
  /** The human name, shown on the tool chip and the approval card ("Invite a user"). */
  title: string;
  /** For a model: what it does and when to use it. */
  description: string;
  effect: ActionEffect;
  role: AppRole;
  /** The app's assistant must ask the person first. Agents over MCP are refused it. */
  confirm?: boolean;
  /** It removes or overwrites something (a danger button; `destructiveHint` for agents). */
  destructive?: boolean;
  /** Running it twice with the same input does nothing more (`idempotentHint`). */
  idempotent?: boolean;
  sensitive?: boolean;
  agent?: false;
  /** `'always'`: a read an agent runs only once the person grants it (listed with the writes). */
  grant?: 'always';
  /** Input fields kept out of audit rows and logs. */
  redact?: readonly string[];
  http?: HttpBinding;
  input: S;
  /** What `run` returns. With it, `run` must return `Infer<output>` (or a `FileResult` for
      `fileOutput()`), the OpenAPI response and the MCP `outputSchema` are generated from it, and
      a check compares real results with it. Without it the reply is documented as "an object". */
  output?: OutputSpec;
  run(ctx: ActionContext, input: Infer<S>): Promise<O>;
  summary?(output: O, input: Infer<S>): string;
  visual?(output: O, input: Infer<S>): AppVisual | undefined;
  forModel?(output: O, input: Infer<S>): string;
  /** The approval card: the one-line title and the exact details. */
  describe?(input: Infer<S>, ctx: ActionContext): ApprovalText | Promise<ApprovalText>;
}

/** A defined action with its types erased, as the registry holds it. */
export interface Action {
  name: string;
  title: string;
  description: string;
  effect: ActionEffect;
  role: AppRole;
  confirm: boolean;
  destructive: boolean;
  idempotent: boolean;
  sensitive: boolean;
  /** Offered to agents at all (false for `agent: false`). */
  agent: boolean;
  grant: 'always' | undefined;
  redact: readonly string[];
  http: HttpBinding | undefined;
  input: ObjectSchema;
  output: OutputSpec | undefined;
  execute(ctx: ActionContext, input: unknown): Promise<ActionOutcome>;
  describe(input: unknown, ctx: ActionContext): Promise<ApprovalText>;
}

/** Whether an agent needs the person's grant to run it: every write, and a read marked
    `grant: 'always'`. */
export const needsGrant = (a: Pick<Action, 'effect' | 'grant'>): boolean =>
  a.effect === 'write' || a.grant === 'always';

const NAME = /^[a-z][a-z0-9_]{1,63}$/;

/* `const S` keeps the schema literal, so `run`'s input is typed from it; the output schema types
   what `run` returns (the first two overloads). The third, `output?: undefined`, is what keeps a
   `run` whose return does not match its `output` from falling through to it and typechecking.
   Contradictions fail here, when the app starts, not on the first call. */
export function defineAction<const S extends ObjectSchema, const R extends Schema>(
  def: ActionDef<S, Infer<R>> & { output: R },
): Action;
export function defineAction<const S extends ObjectSchema>(
  def: ActionDef<S, FileResult> & { output: FileOutput },
): Action;
export function defineAction<const S extends ObjectSchema, O>(
  def: ActionDef<S, O> & { output?: undefined },
): Action;
export function defineAction(def: ActionDef<ObjectSchema, unknown>): Action {
  if (!NAME.test(def.name)) throw new Error(`Bad action name "${def.name}"`);
  if (def.effect !== 'write' && (def.confirm || def.destructive)) {
    throw new Error(`Action "${def.name}": only a write can ask to confirm or be destructive`);
  }
  if (def.grant !== undefined && def.effect === 'write') {
    throw new Error(`Action "${def.name}": a write always needs a grant`);
  }
  const files = fileFieldsOf(def.input).map(([name]) => name);
  if (def.http?.body === 'raw') {
    const { method, path } = def.http;
    if (method === 'GET' || method === 'DELETE') {
      throw new Error(`Action "${def.name}": a ${method} has no body to take raw`);
    }
    if (files.length !== 1) {
      throw new Error(`Action "${def.name}": a raw body needs exactly one file field`);
    }
    const params = new Set([...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1] ?? ''));
    for (const key of Object.keys(def.input.properties ?? {})) {
      if (!files.includes(key) && !params.has(key)) {
        throw new Error(`Action "${def.name}": with a raw body, "${key}" must be a path segment`);
      }
    }
  }
  if (def.http) {
    const params = [...def.http.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1] ?? '');
    for (const p of params) {
      if (!def.input.properties?.[p]) {
        throw new Error(`Action "${def.name}": path segment :${p} is not an input property`);
      }
    }
    if (def.http.method === 'GET' || def.http.method === 'DELETE') {
      for (const [key, schema] of Object.entries(def.input.properties ?? {})) {
        const problem = params.includes(key) ? undefined : queryFieldProblem(schema);
        if (problem) {
          throw new Error(
            `Action "${def.name}": query field "${key}" is ${problem}; a ${def.http.method} query string cannot carry it (use a POST, or flatten it)`,
          );
        }
      }
    }
  }
  if (badDateTime(def.input)) {
    throw new Error(`Action "${def.name}": a date-time input must be made with dateTime()`);
  }
  if (def.output !== undefined && !isFileOutput(def.output)) {
    if (badDateTime(def.output)) {
      throw new Error(`Action "${def.name}": a date-time output must be made with dateTime()`);
    }
    let form: OutputForm;
    try {
      form = outputFormOf(def.output);
    } catch (err) {
      throw new Error(`Action "${def.name}": ${(err as Error).message}`);
    }
    const hasOk = (b: ObjectSchema): boolean =>
      Object.hasOwn(b.properties ?? {}, 'ok') || (b.oneOf ?? []).some(hasOk);
    if (form === 'object' && objectBranches(def.output).some(hasOk)) {
      throw new Error(
        `Action "${def.name}": an object output may not have an "ok" property (it would overwrite the reply's own)`,
      );
    }
  }
  return {
    name: def.name,
    title: def.title,
    description: def.description,
    effect: def.effect,
    role: def.role,
    confirm: def.confirm ?? false,
    destructive: def.destructive ?? false,
    idempotent: def.idempotent ?? false,
    sensitive: def.sensitive ?? false,
    agent: def.agent !== false,
    grant: def.grant,
    // file bytes never reach the audit digest or a log
    redact: [...new Set([...(def.redact ?? []), ...files])],
    http: def.http,
    input: def.input,
    output: def.output,
    async execute(ctx, raw) {
      const input = raw as Record<string, unknown>;
      const result = await def.run(ctx, input);
      const outcome: ActionOutcome = { result };
      const summary = def.summary?.(result, input);
      if (summary !== undefined) outcome.summary = summary;
      const visual = def.visual?.(result, input);
      if (visual !== undefined) outcome.visual = visual;
      const forModel = def.forModel?.(result, input);
      if (forModel !== undefined) outcome.forModel = forModel;
      else if (isFileResult(result)) {
        outcome.forModel = `File "${result.name}" (${result.type}, ${result.size} bytes). The bytes are not shown here.`;
      }
      return outcome;
    },
    async describe(raw, ctx) {
      return (
        (await def.describe?.(raw as Record<string, unknown>, ctx)) ?? {
          title: def.title,
          details: [],
        }
      );
    },
  };
}
