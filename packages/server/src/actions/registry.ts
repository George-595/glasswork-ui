import type { Principal } from '../http/types.ts';
import type { AppRole } from '../register.ts';
import { validate } from '../schema.ts';
import type { Action, ActionContext, ActionOutcome } from './define.ts';

/* The one path every caller takes: find the action (404 when unknown or above the caller's
   role, the same answer, so nobody learns which higher actions exist), check the input against
   its schema, run it. Agents add their own checks on top (mcp), never fewer. */

/** A refusal the HTTP and MCP doors both understand. */
export class ActionError extends Error {
  readonly kind: 'not_found' | 'invalid' | 'forbidden';
  readonly code: string;
  constructor(kind: ActionError['kind'], code: string, message: string) {
    super(message);
    this.name = 'ActionError';
    this.kind = kind;
    this.code = code;
  }
}

export interface RegistryOptions {
  /** Each role's rank; a higher rank may run everything a lower one may. */
  roleRank: Readonly<Record<AppRole, number>>;
}

export interface ActionRegistry {
  /** Every action, in definition order. */
  readonly all: readonly Action[];
  /** The actions this person may run. */
  list(user: Principal): Action[];
  mayRun(user: Principal, action: Action): boolean;
  /** A role's rank (higher may run more); unknown roles rank below every known one. */
  rankOf(role: AppRole): number;
  find(user: Principal, name: string): Action;
  check(action: Action, raw: unknown): unknown;
  run(ctx: ActionContext, name: string, raw: unknown): Promise<ActionOutcome>;
}

export function createActionRegistry(
  actions: readonly Action[],
  options: RegistryOptions,
): ActionRegistry {
  const byName = new Map<string, Action>();
  const routes = new Set<string>();
  for (const a of actions) {
    if (byName.has(a.name)) throw new Error(`Action "${a.name}" is defined twice`);
    if (!(a.role in options.roleRank))
      throw new Error(`Action "${a.name}": unknown role "${a.role}"`);
    if (a.http) {
      const key = `${a.http.method} ${a.http.path.replace(/:[A-Za-z0-9_]+/g, ':')}`;
      if (routes.has(key)) throw new Error(`Action "${a.name}": ${key} is bound twice`);
      routes.add(key);
    }
    byName.set(a.name, a);
  }
  const rank = (role: AppRole) => options.roleRank[role] ?? Number.NEGATIVE_INFINITY;
  const mayRun = (user: Principal, action: Action) => rank(user.role) >= rank(action.role);

  function find(user: Principal, name: string): Action {
    const action = byName.get(name);
    if (!action || !mayRun(user, action)) {
      throw new ActionError(
        'not_found',
        'unknown_action',
        `There is no action "${name.slice(0, 64)}".`,
      );
    }
    return action;
  }

  function check(action: Action, raw: unknown): unknown {
    const r = validate(action.input, raw ?? {});
    if (!r.ok) throw new ActionError('invalid', 'invalid_input', r.error);
    return r.value;
  }

  return {
    all: actions,
    list: (user) => actions.filter((a) => mayRun(user, a)),
    mayRun,
    rankOf: rank,
    find,
    check,
    async run(ctx, name, raw) {
      const action = find(ctx.user, name);
      return action.execute(ctx, check(action, raw));
    },
  };
}
