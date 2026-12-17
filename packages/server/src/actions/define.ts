import { isFileResult } from '../http/file.ts';
import type { Principal } from '../http/types.ts';
import type { AppRole, AppVisual } from '../register.ts';
import { fileFieldsOf, type Infer, type ObjectSchema } from '../schema.ts';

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
    `{ ok: true, ...result }` (or `{ ok: true, result }` when the result is not an object). */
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
  execute(ctx: ActionContext, input: unknown): Promise<ActionOutcome>;
  describe(input: unknown, ctx: ActionContext): Promise<ApprovalText>;
}

/** Whether an agent needs the person's grant to run it: every write, and a read marked
    `grant: 'always'`. */
export const needsGrant = (a: Pick<Action, 'effect' | 'grant'>): boolean =>
  a.effect === 'write' || a.grant === 'always';

const NAME = /^[a-z][a-z0-9_]{1,63}$/;

/* `const S` keeps the schema literal, so `run`'s input is typed from it. Contradictions fail
   here, when the app starts, not on the first call. */
export function defineAction<const S extends ObjectSchema, O>(def: ActionDef<S, O>): Action {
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
    async execute(ctx, raw) {
      const input = raw as Infer<S>;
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
      return (await def.describe?.(raw as Infer<S>, ctx)) ?? { title: def.title, details: [] };
    },
  };
}
