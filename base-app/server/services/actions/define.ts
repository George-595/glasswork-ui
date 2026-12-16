import {
  type Action,
  ActionError,
  type ActionRegistry,
  createActionRegistry as createRegistry,
} from '@apps/server/actions';
import type { Role } from '../../../shared/api.ts';
import { ServiceError } from '../errors.ts';

/* Actions are defined with @apps/server's `defineAction` (docs/AGENT-ACCESS.md in glasswork-ui):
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
} from '@apps/server/actions';
export type { ActionRegistry };

export const ROLE_RANK: Readonly<Record<Role, number>> = { viewer: 0, editor: 1, admin: 2 };

function asServiceError(err: unknown): unknown {
  return err instanceof ActionError ? new ServiceError(err.kind, err.code, err.message) : err;
}

export function createActionRegistry(actions: readonly Action[]): ActionRegistry {
  const registry = createRegistry(actions, { roleRank: ROLE_RANK });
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
