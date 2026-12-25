import {
  type Action,
  ActionError,
  type ActionRegistry,
  createActionRegistry as createRegistry,
  type RegistryOptions,
} from '@glassyard/server/actions';
import type { Role } from '../../../shared/api.ts';
import { ServiceError } from '../errors.ts';

/* Actions are defined with @glassyard/server's `defineAction` (docs/AGENT-ACCESS.md in glassyard):
   one definition reached by a page (POST /api/actions/:name, or the action's own `http`
   route), by the assistant as a tool, and by an agent over MCP. This file only says how this
   app ranks its roles and turns the package's refusals into the app's ServiceError, so the
   routes and the assistant keep one error type. */

export {
  type Action,
  type ActionContext,
  type ActionEffect,
  type ActionOutcome,
  type ApprovalText,
  defineAction,
} from '@glassyard/server/actions';
export type { ActionRegistry };

export const ROLE_RANK: Readonly<Record<Role, number>> = { viewer: 0, editor: 1, admin: 2 };

function asServiceError(err: unknown): unknown {
  return err instanceof ActionError ? new ServiceError(err.kind, err.code, err.message) : err;
}

export function createActionRegistry(
  actions: readonly Action[],
  options: Pick<RegistryOptions, 'outputCheck' | 'onOutputMismatch'> = {},
): ActionRegistry {
  const registry = createRegistry(actions, { roleRank: ROLE_RANK, ...options });
  return {
    ...registry,
    find(user, name) {
      try {
        return registry.find(user, name);
      } catch (err) {
        throw asServiceError(err);
      }
    },
    check(action, raw) {
      try {
        return registry.check(action, raw);
      } catch (err) {
        throw asServiceError(err);
      }
    },
    async run(ctx, name, raw) {
      try {
        return await registry.run(ctx, name, raw);
      } catch (err) {
        throw asServiceError(err);
      }
    },
  };
}

/* What the in-app assistant is offered. A model never gets more than it had before every route
   became an action: reads and visuals that are not sensitive, and writes only when they ask the
   person first (`confirm`, an approval card showing exactly what will change), plus the one
   it always ran directly. Sensitive
   actions stay with the person in the app, except the two the assistant has always offered
   behind their approval cards. `agent: false` actions are not for models at all. The assistant
   sees the registry through this, so the model cannot even name the rest. */
const ASSISTANT_SENSITIVE = new Set(['invite_user', 'update_user']);
/* Writes it has always run without a card: saving a view only adds to the person's own list. */
const ASSISTANT_DIRECT_WRITES = new Set(['save_view']);
export const offered = (a: Action): boolean => {
  if (!a.agent) return false;
  if (a.sensitive) return a.confirm && ASSISTANT_SENSITIVE.has(a.name);
  if (a.effect !== 'write') return true;
  return a.confirm || ASSISTANT_DIRECT_WRITES.has(a.name);
};

export function assistantRegistry(registry: ActionRegistry): ActionRegistry {
  const unknown = (name: string) =>
    new ServiceError('not_found', 'unknown_action', `There is no action "${name.slice(0, 64)}".`);
  return {
    ...registry,
    list: (user) => registry.list(user).filter(offered),
    find(user, name) {
      const action = registry.find(user, name);
      if (!offered(action)) throw unknown(name);
      return action;
    },
    async run(ctx, name, raw) {
      if (!offered(registry.find(ctx.user, name))) throw unknown(name);
      return registry.run(ctx, name, raw);
    },
  };
}
