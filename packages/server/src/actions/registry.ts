import { isFileResult } from '../http/file.ts';
import type { Principal } from '../http/types.ts';
import type { AppRole } from '../register.ts';
import { validate } from '../schema.ts';
import { type Action, type ActionContext, type ActionOutcome, isFileOutput } from './define.ts';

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
  /** Check each web result against the action's `output`: 'throw' in tests, 'log' in
      development, 'off' (default) in production. It uses `validate` for its verdict only: the
      web reply is the result unchanged, never the stripped copy. The MCP door checks always. */
  outputCheck?: 'off' | 'log' | 'throw';
  /** Told of each mismatch under 'log'. The message names a path and a rule, never a value. */
  onOutputMismatch?(action: string, error: string): void;
}

/** Why `result` is not what `action.output` says, or undefined when it is (or nothing is
    declared). The message names a path and a rule, never a value. For a schema output the
    stripped copy `validate` made is `value`. */
export function outputProblem(
  action: Pick<Action, 'output'>,
  result: unknown,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const { output } = action;
  if (output === undefined) return { ok: true, value: result };
  if (isFileOutput(output)) {
    if (!isFileResult(result)) return { ok: false, error: 'result: must be a file' };
    if (output.types && !output.types.includes(result.type)) {
      return { ok: false, error: 'result: is not one of the declared file types' };
    }
    return { ok: true, value: result };
  }
  const r = validate(output, result);
  return r.ok ? { ok: true, value: r.value } : { ok: false, error: r.error };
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
  /** Compares a web result with the action's `output` as `outputCheck` says: throws under
      'throw', calls `onOutputMismatch` under 'log', does nothing under 'off'. */
  checkOutput(action: Action, result: unknown): void;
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

  const mode = options.outputCheck ?? 'off';
  function checkOutput(action: Action, result: unknown): void {
    if (mode === 'off' || action.output === undefined) return;
    const r = outputProblem(action, result);
    if (r.ok) return;
    if (mode === 'throw') {
      throw new Error(
        `Action "${action.name}" returned a result that does not match its output: ${r.error}`,
      );
    }
    options.onOutputMismatch?.(action.name, r.error);
  }

  return {
    all: actions,
    list: (user) => actions.filter((a) => mayRun(user, a)),
    mayRun,
    rankOf: rank,
    find,
    check,
    checkOutput,
    async run(ctx, name, raw) {
      const action = find(ctx.user, name);
      return action.execute(ctx, check(action, raw));
    },
  };
}
