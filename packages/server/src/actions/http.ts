import { type ErrorStore, markCaptured, wasCaptured } from '../errors/index.ts';
import { HttpError } from '../http/errors.ts';
import { isFileResult, sendFile } from '../http/file.ts';
import { readJsonBody, sendJson } from '../http/json.ts';
import { readRawBody } from '../http/raw-body.ts';
import type { AuthLevel, RequestContext, Route } from '../http/types.ts';
import {
  fileFieldsOf,
  fileJsonBodyLimit,
  fileTypesOf,
  fileValueOf,
  type Schema,
  schemaType,
} from '../schema.ts';
import type { FinishedSpan, Tracer } from '../trace/index.ts';
import { type Action, outputFormOf } from './define.ts';
import { traceAction } from './dispatch.ts';
import { ActionError, type ActionRegistry } from './registry.ts';

/* Each action with an `http` binding becomes a route, so a page keeps its REST URL and the
   route can never drift from the tool an agent sees: the input is the action's schema, the
   check is the registry's, the code is the action's. */

export interface ActionRoutesOptions {
  /** The caller's address (the app's proxy rules decide it). */
  ip(ctx: RequestContext): string;
  /** Turns the app's own errors into HttpErrors; anything returned unchanged becomes a 500. */
  mapError?(err: unknown): unknown;
  /** The route's auth level, for all actions or chosen per action (an app whose router asks
      the effective role at its door maps `action.role` to its level, so a too-low role is
      refused there, a 403, before the app's gate runs). Default 'user': every action needs a
      signed-in person, and the registry's role check answers 404 for a role too low. */
  auth?: AuthLevel | ((action: Action) => AuthLevel);
  /** Largest JSON body, in bytes; default 64 KiB. */
  bodyLimitBytes?: number;
  /** The caller's session token (the cookie value), handed to the action as
      `ctx.sessionToken` for the few that act on "this session". */
  sessionToken?(ctx: RequestContext): string | undefined;
  /** An `internal` span `action <name>` around each run (never its input or result). */
  tracer?: Tracer;
  /** Where an action's unexpected failure (one that would answer 500) is recorded, as
      `{ source: 'action', location: <name> }`. */
  errors?: Pick<ErrorStore, 'capture'>;
  /** Recent spans (`recentTraces`), so a failed action is stored with the spans of its trace. */
  recent?: { take(traceId: string): FinishedSpan[] };
}

/** The largest JSON body this action takes: `fallback` for an ordinary action, and for one with a
    file field the base64 form of the biggest file plus 64 KiB. Per action, so one upload size
    never raises the limit of the rest. */
export function actionBodyLimit(action: Pick<Action, 'input'>, fallback: number): number {
  const files = fileFieldsOf(action.input);
  return files.length === 0
    ? fallback
    : Math.max(fallback, ...files.map(([, f]) => fileJsonBodyLimit(f.maxBytes)));
}

const STATUS: Record<ActionError['kind'], number> = {
  not_found: 404,
  invalid: 400,
  forbidden: 403,
};

export function toHttpError(err: unknown, mapError?: (e: unknown) => unknown): unknown {
  if (err instanceof ActionError) return new HttpError(STATUS[err.kind], err.code, err.message);
  return mapError ? mapError(err) : err;
}

/* Query strings are text; the schema says what each field is. Only plain numbers and the
   words true/false (or 1/0) are converted, anything else is left for the check to refuse. */
function fromQuery(schema: Schema | undefined, values: string[]): unknown {
  const one = values[values.length - 1] ?? '';
  if (!schema) return one;
  switch (schemaType(schema)) {
    case 'integer':
    case 'number':
      return /^-?\d+(\.\d+)?$/.test(one) ? Number(one) : one;
    case 'boolean':
      return one === 'true' || one === '1' ? true : one === 'false' || one === '0' ? false : one;
    case 'array':
      return values.map((v) => fromQuery('items' in schema ? schema.items : undefined, [v]));
    default:
      return one;
  }
}

export function inputOf(
  action: Action,
  ctx: RequestContext,
  body: unknown,
): Record<string, unknown> {
  const props = action.input.properties ?? {};
  // no prototype, so a body's own "__proto__" key is just a key the schema refuses or drops
  const input: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const method = action.http?.method ?? 'POST';
  if (method === 'GET' || method === 'DELETE') {
    for (const key of new Set(ctx.url.searchParams.keys())) {
      input[key] = fromQuery(props[key], ctx.url.searchParams.getAll(key));
    }
  } else if (body !== undefined) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new HttpError(400, 'invalid_body', 'The body must be a JSON object.');
    }
    for (const [key, value] of Object.entries(body)) input[key] = value;
  }
  // path segments last, so a body can never point the action at another row
  for (const [key, value] of Object.entries(ctx.params)) input[key] = value;
  return input;
}

export function actionRoutes(registry: ActionRegistry, options: ActionRoutesOptions): Route[] {
  const limit = options.bodyLimitBytes ?? 64 * 1024;
  return registry.all
    .filter((a) => a.http)
    .map((action) => {
      const http = action.http as NonNullable<Action['http']>;
      return {
        method: http.method,
        path: http.path,
        auth: typeof options.auth === 'function' ? options.auth(action) : (options.auth ?? 'user'),
        // the action registry checks the action's own input schema, and a raw file body is read
        // by the handler, so the router reads nothing here
        input: {
          custom: 'The action registry checks the action input; a file body is read raw',
        },
        handler: async (ctx: RequestContext) => {
          if (!ctx.principal) throw new HttpError(401, 'unauthenticated', 'Sign in to use this.');
          const hasBody = http.method !== 'GET' && http.method !== 'DELETE';
          const [fileField, fileSchema] = fileFieldsOf(action.input)[0] ?? [];
          let input: Record<string, unknown>;
          if (http.body === 'raw' && fileField && fileSchema) {
            const { bytes, mediaType } = await readRawBody(ctx.req, {
              maxBytes: fileSchema.maxBytes,
              mediaTypes: fileTypesOf(fileSchema),
            });
            const file = fileValueOf(fileSchema, bytes, mediaType);
            if (!file.ok) {
              const [status, code] =
                file.kind === 'too_large'
                  ? ([413, 'file_too_large'] as const)
                  : file.kind === 'empty'
                    ? ([400, 'empty_body'] as const)
                    : ([415, 'unsupported_media_type'] as const);
              throw new HttpError(status, code, file.message, true);
            }
            input = inputOf(action, ctx, undefined);
            input[fileField] = file.value;
          } else {
            const body = hasBody
              ? await readOptionalJson(ctx, http.bodyLimitBytes ?? actionBodyLimit(action, limit))
              : undefined;
            input = inputOf(action, ctx, body);
          }
          const sessionToken = options.sessionToken?.(ctx);
          const refused = (err: unknown): boolean => {
            const mapped = toHttpError(err, options.mapError);
            return mapped instanceof HttpError;
          };
          try {
            const runCtx = {
              user: ctx.principal,
              ip: options.ip(ctx),
              now: new Date(),
              actor: { kind: 'person' as const },
              ...(sessionToken ? { sessionToken } : {}),
            };
            const execute = () => registry.run(runCtx, action.name, input);
            const outcome = options.tracer
              ? await traceAction(options.tracer, action, runCtx, 'person', execute, refused)
              : await execute();
            const r = outcome.result;
            registry.checkOutput(action, r);
            if (isFileResult(r)) return await sendFile(ctx.req, ctx.res, r);
            sendJson(ctx.res, http.status ?? 200, replyOf(action, r));
          } catch (err) {
            if (options.errors && !refused(err)) {
              // the router sees this error next: it must not capture it again as 'http'
              markCaptured(err);
              // the request's span is active here (the server runs the route inside it); the
              // action's own span has ended, so its spans are in `recent` with the trace's
              const active = options.tracer?.activeContext() ?? null;
              options.errors.capture({
                source: 'action',
                location: action.name,
                error: err,
                ...(active
                  ? {
                      traceId: active.traceId,
                      spanId: active.spanId,
                      ...(options.recent ? { spans: options.recent.take(active.traceId) } : {}),
                    }
                  : {}),
              });
            }
            const thrown = toHttpError(err, options.mapError);
            if (options.errors && wasCaptured(err)) markCaptured(thrown);
            throw thrown;
          }
        },
      } satisfies Route;
    });
}

/* The web reply (docs/CONTRACT.md 1b). A declared output fixes the envelope by its form; without
   one the value decides, as before. `ok: true` goes last in the object form so a result's own
   `ok` can never overwrite it. */
function replyOf(action: Action, r: unknown): Record<string, unknown> {
  const isObject = typeof r === 'object' && r !== null && !Array.isArray(r);
  switch (outputFormOf(action.output)) {
    case 'object':
      return { ...(isObject ? r : {}), ok: true };
    case 'value':
      return { ok: true, result: r };
    default:
      return isObject
        ? { ...r, ok: true }
        : r === undefined
          ? { ok: true }
          : { ok: true, result: r };
  }
}

/* An empty body is an empty input; otherwise it must be JSON. */
async function readOptionalJson(ctx: RequestContext, limit: number): Promise<unknown> {
  const length = ctx.req.headers['content-length'];
  const chunked = ctx.req.headers['transfer-encoding'] !== undefined;
  if ((length === '0' || (length === undefined && !chunked)) && !ctx.req.headers['content-type']) {
    return undefined;
  }
  return readJsonBody(ctx.req, limit);
}
