import type { RequestGate } from '../http/types.ts';
import type { Action, ActionContext, ActionOutcome } from './define.ts';
import type { ActionRegistry } from './registry.ts';

/* The one path a door takes once it has found its action: the app's gate, the input check,
   the run. It never looks an action up: each door finds the action its own way first (the
   MCP door's refusals and audit, the assistant's offered-tools filter, the page's router) and
   keeps those answers, so `dispatch` can never widen what a door allows. */

/** What a gate is asked about a call to `action`: the method and path of the action's own
    route with its `:name` segments filled from the input (`/api/files/f_123`, not the
    pattern), or `/api/actions/<name>` for an action with no route. */
export function gateRequestFor(action: Action, raw: unknown): { method: string; path: string } {
  const method = action.http?.method ?? (action.effect === 'write' ? 'POST' : 'GET');
  if (!action.http) return { method, path: `/api/actions/${action.name}` };
  const input =
    typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
  const path = action.http.path.replace(/:([A-Za-z0-9_]+)/g, (whole, key: string) => {
    const value = input?.[key];
    return typeof value === 'string' || typeof value === 'number'
      ? encodeURIComponent(String(value))
      : whole;
  });
  return { method, path };
}

export interface DispatchOptions {
  registry: ActionRegistry;
  action: Action;
  ctx: ActionContext;
  raw: unknown;
  /** The app's request gate (maintenance, demo). A refusal is its HttpError, thrown here. */
  gate?: RequestGate | undefined;
}

/** Gate, check, execute. Throws the gate's HttpError, the registry's ActionError (or the
    app's own wrapped error) for a bad input, or what the action throws. */
export async function dispatch(options: DispatchOptions): Promise<ActionOutcome> {
  const { registry, action, ctx, raw, gate } = options;
  if (gate) await gate({ principal: ctx.user, ...gateRequestFor(action, raw) });
  const input = registry.check(action, raw);
  return action.execute(ctx, input);
}
