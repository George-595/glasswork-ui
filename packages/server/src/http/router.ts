import type { ServerResponse } from 'node:http';
import { wasCaptured } from '../errors/captured.ts';
import { fingerprintOf } from '../errors/fingerprint.ts';
import type { CapturedError } from '../errors/types.ts';
import { errorFields } from '../log/logger.ts';
import { validate } from '../schema.ts';
import { errorTypeOf } from '../trace/tracer.ts';
import type { Span } from '../trace/types.ts';
import { standardPolicy } from './authorize.ts';
import { HttpError } from './errors.ts';
import { readJsonBody, sendError } from './json.ts';
import { loggablePath } from './log-path.ts';
import { DEFAULT_JSON_BYTES } from './route-input.ts';
import type { ApiDeps, RequestContext, Route } from './types.ts';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/* Who made a request while "viewing as" a lower role the REAL person's id and
   the acting role, set by `dispatch` once the session is known, read by the request log line so
   what a viewing-as admin does is logged under their own id. Absent for everyone else. */
export const actingAs = new WeakMap<ServerResponse, { userId: string; actingRole: string }>();

/* The request's span, set by `createApiServer` when it has `observe`. Keyed by the response, like
   `actingAs`, so the SSR handler (which sees only req and res) finds it too. Absent otherwise. */
export const observed = new WeakMap<ServerResponse, Span>();

/* The unexpected error of a response (never an HttpError), kept until the span has ended: the
   server captures it after `finish`, outside any transaction. */
export const unexpected = new WeakMap<ServerResponse, CapturedError>();

/* Set by the server once a response is over (finished, or the client went away): an error
   recorded after that point is captured at once, since no later event will do it. */
export const afterEnd = new WeakMap<ServerResponse, () => void>();

/** Notes an unexpected error on the response's span and for capture. Does nothing without
    `observe`. `location` is a route template or a fixed word, never a path. */
export function recordUnexpected(
  res: ServerResponse,
  source: CapturedError['source'],
  location: string,
  error: unknown,
  requestId: string,
): void {
  const span = observed.get(res);
  if (!span) return;
  const { traceId, spanId } = span.spanContext();
  span.setStatus({ code: 'error', errorType: errorTypeOf(error) });
  // an action (or tool call) already captured this error under its own source: a second capture
  // here would make a second group and a second alert for one crash
  if (wasCaptured(error)) return;
  try {
    span.setAttribute(
      'app.error.fingerprint',
      fingerprintOf({ source, location, error }).fingerprint,
    );
  } catch {
    // grouping is best effort; the capture computes its own
  }
  unexpected.set(res, { source, location, error, traceId, spanId, requestId });
  afterEnd.get(res)?.();
}

/* A route path is literal segments, or `:name` segments that capture one
   non-empty segment each ('/api/transactions/:id'), optionally ending in one `*name` segment that
   captures the rest of the path, at least one segment, decoded segment by segment and joined
   with '/' ('/api/files/raw/*path'). Returns the captures, or null when the request path does
   not fit. A literal path never captures. */
export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  if (!pattern.includes(':') && !pattern.includes('*')) return pattern === pathname ? {} : null;
  const want = pattern.split('/');
  const got = pathname.split('/');
  const last = want.at(-1) ?? '';
  if (last.startsWith('*')) {
    const head = matchPath(want.slice(0, -1).join('/'), got.slice(0, want.length - 1).join('/'));
    const rest = got.slice(want.length - 1);
    if (!head || rest.length === 0 || rest.some((g) => g === '')) return null;
    try {
      return { ...head, [last.slice(1)]: rest.map((g) => decodeURIComponent(g)).join('/') };
    } catch {
      return null;
    }
  }
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i] ?? '';
    const g = got[i] ?? '';
    if (w.startsWith(':')) {
      if (g === '') return null;
      try {
        params[w.slice(1)] = decodeURIComponent(g);
      } catch {
        return null;
      }
    } else if (w !== g) {
      return null;
    }
  }
  return params;
}

/* Never throws: every outcome is written to the response. In order:
   match → 404/405; state-changing request from a foreign Origin → 403 (unless the route says
   `anyOrigin`); the authorize policy → 401/403; the optional gate (maintenance mode → 503); the
   declared JSON body, read and checked (400 `invalid_body`); handler; an HttpError → its envelope; anything
   else → 500 with an errorId that matches the logged line, and no details. */
export async function dispatch(
  ctx: Omit<RequestContext, 'principal' | 'params'>,
  deps: Pick<ApiDeps, 'routes' | 'settings' | 'authenticate' | 'gate' | 'authorize' | 'logQuery'>,
): Promise<void> {
  const { req, res, url, log } = ctx;
  const method = req.method ?? '';
  const matched = deps.routes.flatMap((route) => {
    const params = matchPath(route.path, url.pathname);
    return params ? [{ route, params }] : [];
  });
  const matches = matched.map((m) => m.route);
  if (matches.length === 0) {
    sendError(res, 404, 'not_found', 'No such route');
    return;
  }
  const hit = matched.find((m) => m.route.method === method);
  const route: Route | undefined = hit?.route;
  const span = observed.get(res);
  if (span && route) {
    span.updateName(`${route.method} ${route.path}`);
    span.setAttribute('http.route', route.path);
  }
  if (!hit || !route) {
    const allow = [...new Set(matches.map((candidate) => candidate.method))].join(', ');
    sendError(res, 405, 'method_not_allowed', `Use ${allow} for this route`, { allow });
    return;
  }

  try {
    // Cross-site request forgery: a browser always sends Origin on these.
    const origin = req.headers.origin;
    if (
      MUTATING.has(method) &&
      !route.anyOrigin &&
      origin !== undefined &&
      !deps.settings.allowedOrigins.includes(origin)
    ) {
      throw new HttpError(403, 'forbidden_origin', 'Origin is not allowed');
    }

    const principal = await deps.authenticate(req.headers.cookie);
    if (principal?.actingRole) {
      actingAs.set(res, { userId: principal.id, actingRole: principal.actingRole });
    }
    (deps.authorize ?? standardPolicy)(route, principal);

    await deps.gate?.({ principal, method, path: url.pathname });

    // `{ json }` input: read and check here, after auth and the gate, so a refused caller never
    // makes the server read a body. `{ none }` and `{ custom }` never read.
    const body = await readDeclaredBody(route, req);

    await route.handler({
      ...ctx,
      params: hit.params,
      principal,
      ...(body === undefined ? {} : { body }),
    });
  } catch (err) {
    if (err instanceof HttpError) {
      if (!res.headersSent) {
        const headers: Record<string, string> = err.closeConnection ? { connection: 'close' } : {};
        sendError(res, err.status, err.code, err.message, headers, undefined, err.details);
      } else {
        endStarted(res);
      }
      return;
    }
    const errorId = ctx.requestId;
    recordUnexpected(res, 'http', `${method} ${route.path}`, err, errorId);
    log.error('unhandled error', {
      errorId,
      method,
      path: loggablePath(url.pathname + url.search, deps.logQuery),
      ...errorFields(err),
    });
    if (!res.headersSent) {
      sendError(res, 500, 'internal_error', 'Something went wrong on the server.', {}, errorId);
    } else {
      endStarted(res);
    }
  }
}

async function readDeclaredBody(route: Route, req: RequestContext['req']): Promise<unknown> {
  const input = route.input;
  if (!input || !('json' in input)) return undefined;
  const raw = await readJsonBody(req, input.maxBytes ?? DEFAULT_JSON_BYTES);
  const checked = validate(input.json, raw);
  if (!checked.ok) throw new HttpError(400, 'invalid_body', checked.error);
  return checked.value;
}

/* A handler failed after it began a streamed response (SSE): the status is gone, so the best
   that can be done is to end the stream rather than leave the client waiting on it. */
function endStarted(res: ServerResponse): void {
  if (!res.writableEnded) res.end();
}
