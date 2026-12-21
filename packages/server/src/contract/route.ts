import type { ActionRegistry } from '../actions/registry.ts';
import { HttpError } from '../http/errors.ts';
import { sendJson } from '../http/json.ts';
import type { Principal, Route } from '../http/types.ts';
import { buildOpenApi, type OpenApiOptions } from './openapi.ts';

export interface OpenApiRouteOptions {
  build: Omit<OpenApiOptions, 'actions' | 'routes'>;
  registry: Pick<ActionRegistry, 'list' | 'all'>;
  routes: readonly Route[];
  /** Whether this person may call the route (their level, by the app's policy). */
  authorize(principal: Principal, route: Route): boolean;
  /** Default `/api/openapi.json`. */
  path?: string;
}

/** `GET /api/openapi.json`, for a signed-in person. The document is rebuilt for each caller from
    the actions they may run (`registry.list`, the set `GET /api/actions` lists) and the routes
    they may call, never pruned from a full snapshot: a viewer's tags and `info.version` say
    nothing about admin operations (docs/CONTRACT.md 2b). Exempt from `assertAgentComplete` with
    the reason "the description of the API; agents read tools over MCP". */
export function openApiRoute(options: OpenApiRouteOptions): Route {
  return {
    method: 'GET',
    path: options.path ?? '/api/openapi.json',
    auth: 'user',
    summary: 'This API, as an OpenAPI 3.1 document, for what the caller may use',
    handler: async (ctx) => {
      const principal = ctx.principal;
      if (!principal) throw new HttpError(401, 'unauthenticated', 'Sign in first.');
      const document = buildOpenApi({
        ...options.build,
        actions: options.registry.list(principal),
        allActions: options.registry.all,
        routes: options.routes.filter((r) => options.authorize(principal, r)),
      });
      sendJson(ctx.res, 200, document, { 'cache-control': 'private, no-store' });
    },
  };
}
