/* Query spans. A DbClient whose statements make `client` spans under the active span. Never records
   SQL text or parameters: only an operation keyword and, when it is identifier-shaped, a table
   name (docs: the privacy rule, `trace/attributes.ts`). Wrap the raw client first and put
   `withAfterCommit` over the result, never the other way round: `afterCommit` finds its queue by
   the identity of the `tx` it is given, and this wrapper hands out its own `tx`. */
import { errorTypeOf } from '../trace/tracer.ts';
import type { Attributes, Tracer } from '../trace/types.ts';
import type { DbClient, DbExecutor, ExecResult, Row, SqlParam } from './types.ts';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const KEYWORD = /^[A-Za-z]{1,30}/;
const CODE = /^[A-Za-z0-9_.-]{1,40}$/;

/** "SELECT users", "INSERT jobs", "UPDATE error_groups"; the first keyword alone when the target
    is not identifier-shaped (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/ after stripping one pair of " or `
    quotes). `WITH` stays `WITH`. */
export function querySummary(sql: string): {
  summary: string;
  operation: string;
  collection?: string;
} {
  // String literals and comments can hold anything: blank them before reading a word.
  const text = String(sql)
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  const operation = (KEYWORD.exec(text)?.[0] ?? 'QUERY').toUpperCase();
  let target: string | undefined;
  switch (operation) {
    case 'SELECT':
    case 'DELETE':
      target = /\bFROM\s+([^\s(,;]+)/i.exec(text)?.[1];
      break;
    case 'INSERT':
    case 'REPLACE':
      target = /\bINTO\s+([^\s(,;]+)/i.exec(text)?.[1];
      break;
    case 'UPDATE':
      target = /^UPDATE\s+(?:OR\s+\w+\s+|LOW_PRIORITY\s+|IGNORE\s+)*([^\s(,;]+)/i.exec(text)?.[1];
      break;
    default:
      break;
  }
  const collection = target === undefined ? undefined : identifier(target);
  return collection === undefined
    ? { summary: operation, operation }
    : { summary: `${operation} ${collection}`, operation, collection };
}

function identifier(raw: string): string | undefined {
  let name = raw;
  if (name.length >= 2) {
    const first = name[0];
    if ((first === '"' || first === '`') && name.endsWith(first)) name = name.slice(1, -1);
  }
  return IDENTIFIER.test(name) ? name : undefined;
}

function statusCodeOf(err: unknown): string | undefined {
  try {
    const code = (err as { code?: unknown } | null)?.code;
    const text = typeof code === 'string' || typeof code === 'number' ? String(code) : '';
    return CODE.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

/** A DbClient whose queries make `client` spans under the active span (none at the top level, so
    background noise makes no traces). Never records SQL text or parameters. */
export function tracedDb(db: DbClient, tracer: Tracer): DbClient {
  function wrap(exec: DbExecutor): DbExecutor {
    async function run<T>(sql: string, call: () => Promise<T>): Promise<T> {
      if (tracer.activeContext() === null) return call();
      const q = querySummary(sql);
      const attributes: Record<string, string> = {
        'db.system.name': exec.driver === 'postgres' ? 'postgresql' : exec.driver,
        'db.operation.name': q.operation,
        'db.query.summary': q.summary,
      };
      if (q.collection !== undefined) attributes['db.collection.name'] = q.collection;
      const span = tracer.startSpan(q.summary, {
        kind: 'client',
        attributes: attributes as Attributes,
      });
      try {
        return await call();
      } catch (err) {
        span.setStatus({ code: 'error', errorType: errorTypeOf(err) });
        const code = statusCodeOf(err);
        if (code !== undefined) span.setAttribute('db.response.status_code', code);
        throw err;
      } finally {
        span.end();
      }
    }
    return {
      get driver() {
        return exec.driver;
      },
      query: <T extends Row = Row>(sql: string, params?: readonly SqlParam[]): Promise<T[]> =>
        run(sql, () => exec.query<T>(sql, params)),
      execute: (sql: string, params?: readonly SqlParam[]): Promise<ExecResult> =>
        run(sql, () => exec.execute(sql, params)),
    };
  }

  const top = wrap(db);
  return {
    get driver() {
      return db.driver;
    },
    query: top.query,
    execute: top.execute,
    ping: () => db.ping(),
    close: () => db.close(),
    ...(db.snapshotTo ? { snapshotTo: db.snapshotTo.bind(db) } : {}),
    transaction(fn, options) {
      // No active span: nothing to hang a transaction on, and the statements inside stay
      // untraced for the same reason.
      if (tracer.activeContext() === null) return db.transaction((tx) => fn(wrap(tx)), options);
      return tracer.startActiveSpan('transaction', { kind: 'internal' }, () =>
        db.transaction((tx) => fn(wrap(tx)), options),
      );
    },
  };
}
