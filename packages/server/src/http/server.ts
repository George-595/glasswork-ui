import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { errorFields } from '../log/logger.ts';
import { parseTraceparent } from '../trace/traceparent.ts';
import type { Span } from '../trace/types.ts';
import { sendError } from './json.ts';
import { loggablePath } from './log-path.ts';
import { actingAs, afterEnd, dispatch, observed, recordUnexpected, unexpected } from './router.ts';
import { applySecurityDefaults } from './security-headers.ts';
import type { ApiDeps } from './types.ts';

export type {
  ApiDeps,
  AuthLevel,
  HttpSettings,
  Principal,
  RequestContext,
  RequestGate,
  Route,
} from './types.ts';

/* By default the API answers only requests addressed to a loopback name. That
   also defeats DNS rebinding, where a web page re-points its own hostname at
   127.0.0.1 and then reads the API as same-origin. settings.publicHosts adds
   names (a container's published host) only when the server is opened up. */
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const DEFAULT_UNTRACED: readonly string[] = ['/api/health'];

/* A method is client-chosen: only the standard ones name a span or a location. */
const methodWord = (method: string | undefined): string =>
  method !== undefined && KNOWN_METHODS.has(method) ? method : 'HTTP';

function hostAllowed(host: string, publicHosts: readonly string[]): boolean {
  if (LOOPBACK_HOST.test(host)) return true;
  const name = host.replace(/:\d+$/, '').toLowerCase();
  return publicHosts.includes(name);
}

/** Whether a path belongs to the routes rather than the client app: `/api` and below, and the
    app's own extra prefixes (a share page under `/s/`, OAuth metadata under
    `/.well-known/oauth-`), which then never fall through to static files or the app shell. */
export function isRouted(pathname: string, prefixes: readonly string[] = []): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    prefixes.some((p) => pathname === p.replace(/\/+$/, '') || pathname.startsWith(p))
  );
}

/* Builds the API server. It is not listening: the caller calls listen().
   Every request gets a request ID (a valid incoming x-request-id is kept), is
   echoed in the x-request-id header, and is logged as one JSON line. */
export function createApiServer(deps: ApiDeps): Server {
  const startedAt = deps.startedAt ?? Date.now();

  return createServer((req, res) => {
    const began = performance.now();
    const incoming = req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', requestId);
    // first, so that whatever answers (this function, the shield, a route, a file) is covered
    if (deps.securityDefaults) applySecurityDefaults(res, deps.securityDefaults);
    let log = deps.log.child({ requestId });
    let span: Span | undefined;

    let url: URL;
    try {
      // Some request-targets ('//', 'http://') make the URL parser throw.
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendError(res, 400, 'bad_request', 'Malformed request target');
      return;
    }
    // 'finish' is a completed reply; 'close' alone is a client that went away first. Either way
    // the span ends and an unexpected error is captured, once.
    let done = false;
    const complete = (finished: boolean): void => {
      if (done) return;
      done = true;
      if (finished) {
        // A page brings dozens of built files with it: one that was sent is not news.
        const built = url.pathname.startsWith('/assets/') && res.statusCode < 400;
        log[built ? 'debug' : 'info']('request', {
          method: req.method ?? '-',
          path: loggablePath(url.pathname + url.search, deps.logQuery),
          status: res.statusCode,
          ms: Math.round(performance.now() - began),
          // viewing as a lower role: the real person's id with the role they acted as
          ...actingAs.get(res),
        });
      }
      if (!span) return;
      // the span ends first, so the failed request's spans are all in `recent` when it is stored
      const status = res.statusCode;
      if (finished) {
        span.setAttribute('http.response.status_code', status);
        if (status >= 500 && !unexpected.has(res))
          span.setStatus({ code: 'error', errorType: String(status) });
      }
      span.end();
      captureFailed();
      // an error recorded from here on (a handler that outlived a client that left)
      afterEnd.set(res, captureFailed);
    };
    const captureFailed = (): void => {
      const failed = unexpected.get(res);
      const o = deps.observe;
      if (!failed || !o?.errors) return;
      unexpected.delete(res);
      o.errors.capture({ ...failed, spans: o.recent?.take(failed.traceId ?? '') ?? [] });
    };
    res.on('finish', () => complete(true));
    res.on('close', () => complete(res.writableFinished));

    if (deps.shield?.(req, res, url)) return;

    if (!hostAllowed(req.headers.host ?? '', deps.settings.publicHosts)) {
      sendError(res, 403, 'forbidden_host', 'This server does not answer for that host name');
      return;
    }

    const observe = deps.observe;
    if (observe && !(observe.untraced ?? DEFAULT_UNTRACED).includes(url.pathname)) {
      const method = methodWord(req.method);
      const link =
        observe.incomingTraceparent === 'link' ? parseTraceparent(req.headers.traceparent) : null;
      span = observe.tracer.startSpan(method, {
        kind: 'server',
        parent: null,
        attributes: {
          'http.request.method': method === 'HTTP' ? '_OTHER' : method,
          'url.scheme': 'encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http',
          'app.request_id': requestId,
        },
        ...(link ? { links: [{ context: link }] } : {}),
      });
      observed.set(res, span);
      const { traceId, spanId } = span.spanContext();
      log = deps.log.child({ requestId, traceId, spanId });
    }

    const isApi = isRouted(url.pathname, deps.routedPrefixes);
    const handle = async (): Promise<void> => {
      // a module or a file is not a request worth a span
      if (!isApi && (await deps.middleware?.()?.(req, res))) {
        span?.discard();
        return;
      }
      if (!isApi && deps.serveStatic && (await deps.serveStatic(req, res))) {
        span?.discard();
        return;
      }
      if (!isApi && deps.ssr && (await deps.ssr(req, res))) return;
      await dispatch({ req, res, url, requestId, log, startedAt }, deps);
    };
    // the span is active for everything the request does, so actions, queries, chat and tool
    // calls become its children and a capture finds its trace
    const run = (): Promise<void> => handle();
    (span && deps.observe ? deps.observe.tracer.withSpan(span, run) : run()).catch(
      (err: unknown) => {
        recordUnexpected(res, 'http', `${methodWord(req.method)} (no route)`, err, requestId);
        log.error('request failed outside a route', { errorId: requestId, ...errorFields(err) });
        if (!res.headersSent) {
          sendError(
            res,
            500,
            'internal_error',
            'Something went wrong on the server.',
            {},
            requestId,
          );
        }
      },
    );
  });
}
