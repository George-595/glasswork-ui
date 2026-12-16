import type { ActionRegistry } from './registry.ts';

/* Complete by check (docs/AGENT-ACCESS.md §5): every route of the app is either the `http`
   binding of an action, so a page and an agent over MCP share one definition, or named in the
   app's exemption list with the reason an agent has no use for it or must not have it. No route
   is grandfathered: a test calls this with the whole route table and fails on what it returns. */

export interface RouteKey {
  method: string;
  path: string;
}

export interface AgentExemption extends RouteKey {
  reason: string;
}

export interface AgentCompleteness {
  /** Routes that are neither an action's binding nor exempt. */
  uncovered: string[];
  /** Exemptions listed more than once. */
  duplicate: string[];
  /** Exemptions with no reason, or a reason too short to say anything. */
  unexplained: string[];
  /** Exemptions for a route that is also an action's binding: one or the other. */
  doubled: string[];
  /** Exemptions for a route the table no longer has. */
  stale: string[];
  /** Action bindings the route table does not serve. */
  unserved: string[];
}

const key = (r: RouteKey): string =>
  `${r.method.toUpperCase()} ${r.path.replace(/:[A-Za-z0-9_]+/g, ':')}`;

const MIN_REASON = 12;

/** What keeps the app from being complete; every list empty means complete. */
export function agentCompleteness(
  routes: readonly RouteKey[],
  registry: Pick<ActionRegistry, 'all'>,
  exemptions: readonly AgentExemption[],
): AgentCompleteness {
  const routeKeys = new Set(routes.map(key));
  const bound = new Set(
    registry.all.flatMap((a) =>
      a.http ? [key({ method: a.http.method, path: a.http.path })] : [],
    ),
  );
  const exempt = new Map(exemptions.map((e) => [key(e), e]));
  const seen = new Set<string>();
  const duplicate = exemptions.map(key).filter((k) => seen.has(k) || !seen.add(k));
  return {
    duplicate,
    uncovered: [...routeKeys].filter((k) => !bound.has(k) && !exempt.has(k)),
    unexplained: exemptions.filter((e) => e.reason.trim().length < MIN_REASON).map(key),
    doubled: [...exempt.keys()].filter((k) => bound.has(k)),
    stale: [...exempt.keys()].filter((k) => !routeKeys.has(k)),
    unserved: [...bound].filter((k) => !routeKeys.has(k)),
  };
}

/** Throws, naming every problem, unless the app is complete. */
export function assertAgentComplete(
  routes: readonly RouteKey[],
  registry: Pick<ActionRegistry, 'all'>,
  exemptions: readonly AgentExemption[],
): void {
  const c = agentCompleteness(routes, registry, exemptions);
  const lines = [
    ...c.uncovered.map(
      (k) => `${k}: neither an action nor exempt (make it an action, or exempt it with a reason)`,
    ),
    ...c.duplicate.map((k) => `${k}: exempt twice`),
    ...c.unexplained.map((k) => `${k}: exempt without a reason`),
    ...c.doubled.map((k) => `${k}: an action and exempt; drop the exemption`),
    ...c.stale.map((k) => `${k}: exempt, but no such route`),
    ...c.unserved.map((k) => `${k}: an action's http binding the route table does not serve`),
  ];
  if (lines.length > 0) {
    throw new Error(`The app is not agent-complete:\n${lines.map((l) => `  ${l}`).join('\n')}`);
  }
}
