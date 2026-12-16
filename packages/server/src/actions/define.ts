import type { Principal } from '../http/types.ts';
import type { AppRole, AppVisual } from '../register.ts';
import type { Infer, ObjectSchema } from '../schema.ts';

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
   agent      false: not offered to agents at all (managing agent access itself). */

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
  redact: readonly string[];
  http: HttpBinding | undefined;
  input: ObjectSchema;
  execute(ctx: ActionContext, input: unknown): Promise<ActionOutcome>;
  describe(input: unknown, ctx: ActionContext): Promise<ApprovalText>;
}

const NAME = /^[a-z][a-z0-9_]{1,63}$/;

/* `const S` keeps the schema literal, so `run`'s input is typed from it. Contradictions fail
   here, when the app starts, not on the first call. */
export function defineAction<const S extends ObjectSchema, O>(def: ActionDef<S, O>): Action {
  if (!NAME.test(def.name)) throw new Error(`Bad action name "${def.name}"`);
  if (def.effect !== 'write' && (def.confirm || def.destructive)) {
    throw new Error(`Action "${def.name}": only a write can ask to confirm or be destructive`);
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
    redact: def.redact ?? [],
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
      return outcome;
    },
    async describe(raw, ctx) {
      return (await def.describe?.(raw as Infer<S>, ctx)) ?? { title: def.title, details: [] };
    },
  };
}
