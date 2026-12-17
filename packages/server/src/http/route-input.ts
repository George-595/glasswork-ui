import type { Infer, ObjectSchema } from '../schema.ts';
import type { RequestContext, Route, RouteInput } from './types.ts';

/* Route input is declared beside the auth level, so a new route cannot forget to check its body.
   `defineRoute` types the handler's `ctx.body`; `assertRouteInputs` is the test that every
   mutating route says what it does with its body. */

/** The default cap on a `{ json }` body, in bytes. */
export const DEFAULT_JSON_BYTES = 16 * 1024;

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MIN_REASON = 12;

type RouteBase = Omit<Route, 'input' | 'handler'>;

/** A route whose body the router reads and checks: `ctx.body` is typed from the schema. */
export function defineRoute<const S extends ObjectSchema>(
  route: RouteBase & {
    input: { readonly json: S; readonly maxBytes?: number };
    handler: (ctx: RequestContext & { body: Infer<S> }) => Promise<void>;
  },
): Route;
/** A route that takes no body, or reads it itself (with a reason). */
export function defineRoute(
  route: RouteBase & {
    input?: { readonly none: true } | { readonly custom: string };
    handler: (ctx: RequestContext) => Promise<void>;
  },
): Route;
export function defineRoute(route: RouteBase & { input?: RouteInput; handler: unknown }): Route {
  return route as Route;
}

/** Throws one error listing every mutating route (POST, PUT, PATCH, DELETE) with no `input`, and
    every `{ custom }` whose reason is shorter than 12 characters. Call it in the app's route
    test on the full route list. */
export function assertRouteInputs(routes: readonly Route[]): void {
  const problems: string[] = [];
  for (const route of routes) {
    const where = `${route.method} ${route.path}`;
    const input = route.input;
    if (input === undefined) {
      if (MUTATING.has(route.method)) {
        problems.push(`${where}: declare input ({ json }, { none: true } or { custom: reason })`);
      }
    } else if ('custom' in input && input.custom.trim().length < MIN_REASON) {
      problems.push(`${where}: custom input needs a reason of at least ${MIN_REASON} characters`);
    }
  }
  if (problems.length > 0) throw new Error(`Route input is not declared:\n${problems.join('\n')}`);
}
