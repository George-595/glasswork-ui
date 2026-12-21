import type { Action } from './define.ts';
import type { ActionRegistry } from './registry.ts';

/* Complete by check (docs/AGENT-ACCESS.md §5): every route of the app is either the `http`
   binding of an action, so a page and an agent over MCP share one definition, or named in the
   app's exemption list with the reason an agent has no use for it or must not have it. No route
   is grandfathered: a test calls this with the whole route table and fails on what it returns. */

export interface RouteKey {
  method: string;
  path: string;
}

export type ExemptionKind = 'mechanism' | 'covered' | 'human-only';

const KINDS: readonly string[] = ['mechanism', 'covered', 'human-only'];

export interface AgentExemption extends RouteKey {
  reason: string;
  /** `mechanism`: sign-in, a stream, a probe, the door itself; no agent has a use for it.
      `covered`: an agent does the same through `coveredBy`. `human-only`: a person decided an
      agent must not have it (`decision` names it). Optional in 1.0.61 (a warning when missing);
      required once `strict` is the default. */
  kind?: ExemptionKind;
  /** kind `covered`: the actions an agent uses instead; each must exist and be offered. */
  coveredBy?: readonly string[];
  /** kind `human-only`: who decided and when, e.g. "George, 21 Dec 2026". */
  decision?: string;
}

export interface AgentCompleteOptions {
  /** Fail on `unkinded`, `badCover`, `undecided` and `hiddenBound` instead of warning. Default
      false in 1.0.61 so an app that passes today still passes after a bump. */
  strict?: boolean;
  /** Whether an agent can ever be offered this action, a connection's role cap aside (an app
      with its own offering rule, or one that wants to treat an action above its cap as hidden,
      says so here). Default: `a.agent && !a.sensitive && !a.confirm`, what the MCP door lists
      today (`agentVisible` less the role check). */
  offered?: (a: Action) => boolean;
  /** Where warnings go; default `console.warn`, one call per check listing every finding. */
  warn?: (message: string) => void;
}

/** What the MCP door lists, role aside. */
export const defaultOffered = (a: Action): boolean => a.agent && !a.sensitive && !a.confirm;

export interface AgentCompleteness {
  /** Routes that are neither an action's binding nor exempt. */
  uncovered: string[];
  /** Exemptions listed more than once. */
  duplicate: string[];
  /** Exemptions with no reason, or a reason too short to say anything. */
  unexplained: string[];
  /** Exemptions for a route bound to an action an agent is offered: one or the other. (A route
      bound to a never-offered action may be exempt.) */
  doubled: string[];
  /** Exemptions for a route the table no longer has. */
  stale: string[];
  /** Action bindings the route table does not serve. */
  unserved: string[];
  /** Exemptions with no kind (or one that is not a kind). */
  unkinded: string[];
  /** `covered` with no names, or naming an action that does not exist or is not offered. */
  badCover: string[];
  /** `human-only` with an empty decision. */
  undecided: string[];
  /** Routes bound to an action that is never offered (sensitive, `agent: false`, confirm, or
      whatever `offered` says) and not exempt: a person can do it, no agent ever can, and nothing
      says why. */
  hiddenBound: string[];
}

const key = (r: RouteKey): string =>
  `${r.method.toUpperCase()} ${r.path.replace(/:[A-Za-z0-9_]+/g, ':')}`;

const MIN_REASON = 12;

/** What keeps the app from being complete; every list empty means complete. */
export function agentCompleteness(
  routes: readonly RouteKey[],
  registry: Pick<ActionRegistry, 'all'>,
  exemptions: readonly AgentExemption[],
  options: Pick<AgentCompleteOptions, 'offered'> = {},
): AgentCompleteness {
  const offered = options.offered ?? defaultOffered;
  const routeKeys = new Set(routes.map(key));
  const bound = new Map<string, Action>();
  for (const a of registry.all) {
    if (a.http) bound.set(key({ method: a.http.method, path: a.http.path }), a);
  }
  const offeredNames = new Set(registry.all.filter(offered).map((a) => a.name));
  const exempt = new Map(exemptions.map((e) => [key(e), e]));
  const seen = new Set<string>();
  const duplicate = exemptions.map(key).filter((k) => seen.has(k) || !seen.add(k));
  const isBadCover = (e: AgentExemption) =>
    e.kind === 'covered' &&
    (!e.coveredBy || e.coveredBy.length === 0 || e.coveredBy.some((n) => !offeredNames.has(n)));
  return {
    duplicate,
    uncovered: [...routeKeys].filter((k) => !bound.has(k) && !exempt.has(k)),
    unexplained: exemptions.filter((e) => e.reason.trim().length < MIN_REASON).map(key),
    doubled: [...exempt.keys()].filter((k) => {
      const a = bound.get(k);
      return a !== undefined && offered(a);
    }),
    stale: [...exempt.keys()].filter((k) => !routeKeys.has(k)),
    unserved: [...bound.keys()].filter((k) => !routeKeys.has(k)),
    unkinded: exemptions.filter((e) => !e.kind || !KINDS.includes(e.kind)).map(key),
    badCover: exemptions.filter(isBadCover).map(key),
    undecided: exemptions
      .filter((e) => e.kind === 'human-only' && (e.decision ?? '').trim() === '')
      .map(key),
    hiddenBound: [...bound]
      .filter(([k, a]) => routeKeys.has(k) && !exempt.has(k) && !offered(a))
      .map(([k]) => k),
  };
}

/** Throws, naming every problem, unless the app is complete. The four newer lists (`unkinded`,
    `badCover`, `undecided`, `hiddenBound`) only warn unless `strict` is true. */
export function assertAgentComplete(
  routes: readonly RouteKey[],
  registry: Pick<ActionRegistry, 'all'>,
  exemptions: readonly AgentExemption[],
  options: AgentCompleteOptions = {},
): void {
  const c = agentCompleteness(routes, registry, exemptions, options);
  const lines = [
    ...c.uncovered.map(
      (k) => `${k}: neither an action nor exempt (make it an action, or exempt it with a reason)`,
    ),
    ...c.duplicate.map((k) => `${k}: exempt twice`),
    ...c.unexplained.map((k) => `${k}: exempt without a reason`),
    ...c.doubled.map((k) => `${k}: an action offered to agents and exempt; drop the exemption`),
    ...c.stale.map((k) => `${k}: exempt, but no such route`),
    ...c.unserved.map((k) => `${k}: an action's http binding the route table does not serve`),
  ];
  const newer = [
    ...c.unkinded.map((k) => `${k}: exempt without a kind (mechanism, covered or human-only)`),
    ...c.badCover.map(
      (k) =>
        `${k}: covered, but coveredBy is empty or names an action that is missing or not offered`,
    ),
    ...c.undecided.map((k) => `${k}: human-only without a decision`),
    ...c.hiddenBound.map(
      (k) => `${k}: bound to an action no agent is offered; exempt it with a kind and a reason`,
    ),
  ];
  if (options.strict) lines.push(...newer);
  else if (newer.length > 0) {
    const warn = options.warn ?? ((m: string) => console.warn(m));
    warn(
      `${newer.length} agent-completeness findings (pass strict: true to fail on them):\n${newer
        .map((l) => `  ${l}`)
        .join('\n')}`,
    );
  }
  if (lines.length > 0) {
    throw new Error(`The app is not agent-complete:\n${lines.map((l) => `  ${l}`).join('\n')}`);
  }
}
