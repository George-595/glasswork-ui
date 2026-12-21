import { fillPath } from '../client/index.ts';
import { HttpError } from '../http/errors.ts';
import type { RequestGate } from '../http/types.ts';
import { errorTypeOf, type Tracer } from '../trace/index.ts';
import type { Action, ActionContext, ActionOutcome } from './define.ts';
import { ActionError, type ActionRegistry } from './registry.ts';

/* The one path a door takes once it has found its action: the app's gate, the input check,
   the run. It never looks an action up: each door finds the action its own way first (the
   MCP door's refusals and audit, the assistant's offered-tools filter, the page's router) and
   keeps those answers, so `dispatch` can never widen what a door allows. */

/** What a gate is asked about a call to `action`: the method and path of the action's own
    route with its `:name` and `*name` segments filled from the input (`fillPath`, the client's own) (`/api/files/f_123`, not the
    pattern), or `/api/actions/<name>` for an action with no route. */
export function gateRequestFor(action: Action, raw: unknown): { method: string; path: string } {
  const method = action.http?.method ?? (action.effect === 'write' ? 'POST' : 'GET');
  if (!action.http) return { method, path: `/api/actions/${action.name}` };
  const input =
    typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
  const path = fillPath(action.http.path, input, false);
  return { method, path };
}

export type ActorKind = 'person' | 'agent' | 'assistant';

export interface DispatchOptions {
  registry: ActionRegistry;
  action: Action;
  ctx: ActionContext;
  raw: unknown;
  /** The app's request gate (maintenance, demo). A refusal is its HttpError, thrown here. */
  gate?: RequestGate | undefined;
  /** An `internal` span `action <name>` around the run. Never the input or the result. */
  tracer?: Tracer | undefined;
  /** Who is calling, for `app.actor`. Default 'person'. */
  actor?: ActorKind | undefined;
}

/** A refusal is a rule or a bad input answering as designed (an `ActionError`, or the `HttpError`
    a gate or the app throws on purpose); anything else is an error. */
export const isRefusal = (err: unknown): boolean =>
  err instanceof ActionError || err instanceof HttpError;

/** A span for a call whose action was never found (a model-chosen name outside the registry):
    named `unknown`, outcome `refused`. Nothing the caller sent is on it. */
export function refusedActionSpan(tracer: Tracer, actor: ActorKind, role?: string): void {
  tracer
    .startSpan('action unknown', {
      attributes: {
        'app.action.name': 'unknown',
        'app.actor': actor,
        'app.action.outcome': 'refused',
        ...(role ? { 'app.role': role } : {}),
      },
    })
    .end();
}

/** Runs `run` inside an `internal` span `action <name>` and sets its outcome: `ok`, `refused`
    (`isRefused` says so; default `isRefusal`) or `error` (status error with the error's type
    only). The error is rethrown after the span has ended. */
export async function traceAction<T>(
  tracer: Tracer,
  action: Pick<Action, 'name' | 'effect'>,
  ctx: Pick<ActionContext, 'user'>,
  actor: ActorKind,
  run: () => Promise<T>,
  isRefused: (err: unknown) => boolean = isRefusal,
): Promise<T> {
  const done = await tracer.startActiveSpan(
    `action ${action.name}`,
    {
      attributes: {
        'app.action.name': action.name,
        'app.action.effect': action.effect,
        'app.actor': actor,
        'app.role': String(ctx.user.role),
      },
    },
    async (span) => {
      try {
        const value = await run();
        span.setAttribute('app.action.outcome', 'ok');
        return { ok: true as const, value };
      } catch (err) {
        if (isRefused(err)) {
          span.setAttribute('app.action.outcome', 'refused');
        } else {
          span.setAttribute('app.action.outcome', 'error');
          span.setStatus({ code: 'error', errorType: errorTypeOf(err) });
        }
        // the throw happens outside the span: a refusal is not a span error
        return { ok: false as const, err };
      }
    },
  );
  if (!done.ok) throw done.err;
  return done.value;
}

/** Gate, check, execute. Throws the gate's HttpError, the registry's ActionError (or the
    app's own wrapped error) for a bad input, or what the action throws. */
export async function dispatch(options: DispatchOptions): Promise<ActionOutcome> {
  const { registry, action, ctx, raw, gate, tracer } = options;
  const run = async (): Promise<ActionOutcome> => {
    if (gate) await gate({ principal: ctx.user, ...gateRequestFor(action, raw) });
    const input = registry.check(action, raw);
    return action.execute(ctx, input);
  };
  return tracer ? traceAction(tracer, action, ctx, options.actor ?? 'person', run) : run();
}
