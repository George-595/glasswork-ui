import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDbClient } from '../db/index.ts';
import { migrate } from '../db/migrate.ts';
import type { DbClient } from '../db/types.ts';
import type { Logger } from '../log/logger.ts';
import { PLATFORM_MIGRATIONS } from '../platform/index.ts';
import { createTracer, memorySink, recentTraces } from '../trace/index.ts';
import { createJobsService, defineJob, PermanentJobError } from './service.ts';

/* Spans and captures of the queue (SPEC HK2): one `consumer` span per run, one capture per job
   that ends `failed` or `dead`, never for `errors.deliver`. */

let db: DbClient;
let clock = new Date('2026-12-21T10:00:00.000Z').getTime();

beforeEach(async () => {
  db = await createDbClient('sqlite::memory:');
  await migrate(db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
  clock = new Date('2026-12-21T10:00:00.000Z').getTime();
});
afterEach(async () => {
  await db.close();
});

function setup(withTracer = true) {
  const sink = memorySink();
  const recent = recentTraces();
  const tracer = createTracer({ service: { name: 't' }, sinks: [sink, recent] });
  const captures: Record<string, unknown>[] = [];
  const logs: Record<string, unknown>[] = [];
  const jobs = createJobsService(db, {
    now: () => new Date(clock),
    random: () => 0.5,
    ...(withTracer ? { tracer, recent } : {}),
    errors: { capture: (e) => void captures.push(e as unknown as Record<string, unknown>) },
    log: {
      debug() {},
      info() {},
      warn: (m: string, f?: Record<string, unknown>) => void logs.push({ m, ...f }),
      error: (m: string, f?: Record<string, unknown>) => void logs.push({ m, ...f }),
    } as unknown as Logger,
  });
  const run = async () => {
    await jobs.tick();
    await jobs.idle();
    clock += 2 * 3_600_000; // past any backoff
  };
  return { sink, jobs, captures, logs, run };
}

const enqueue = (jobs: ReturnType<typeof setup>['jobs'], kind: string, maxAttempts?: number) =>
  db.transaction((tx) => jobs.enqueue(tx, kind, {}, maxAttempts ? { maxAttempts } : {}));

const failing = (kind: string, err: () => Error) =>
  defineJob<undefined>({
    kind,
    parse: () => undefined,
    run: async () => {
      throw err();
    },
  });

describe('job spans and captures', () => {
  it('a job that fails twice and then dies: three spans and one capture with the original error', async () => {
    const t = setup();
    const original = new Error('boom with secret@example.test');
    t.jobs.register(failing('mail.send', () => original));
    await enqueue(t.jobs, 'mail.send', 3);
    await t.run();
    await t.run();
    await t.run();
    const spans = t.sink.spans.filter((s) => s.name === 'job mail.send');
    expect(spans.map((s) => s.attributes['app.job.outcome'])).toEqual(['retry', 'retry', 'dead']);
    expect(spans.map((s) => s.attributes['app.job.attempt'])).toEqual([1, 2, 3]);
    for (const s of spans) {
      expect(s.kind).toBe('consumer');
      expect(s.parentSpanId).toBeNull();
      expect(s.status).toBe('error');
      expect(s.attributes['app.job.kind']).toBe('mail.send');
      expect(JSON.stringify(s)).not.toContain('secret@example.test');
    }
    expect(new Set(spans.map((s) => s.traceId)).size).toBe(3);
    expect(t.captures).toHaveLength(1);
    const c = t.captures[0] as {
      source: string;
      location: string;
      error: unknown;
      traceId: string;
    };
    expect(c).toMatchObject({ source: 'job', location: 'mail.send', error: original });
    expect((c.error as Error).stack).toContain('boom');
    expect(c.traceId).toBe(spans[2]?.traceId);
  });

  it('a permanent failure gives one capture and a `failed` span', async () => {
    const t = setup();
    t.jobs.register(failing('bad.address', () => new PermanentJobError('no such row')));
    await enqueue(t.jobs, 'bad.address');
    await t.run();
    const [span] = t.sink.spans;
    expect(span?.attributes['app.job.outcome']).toBe('failed');
    expect(t.captures).toHaveLength(1);
    expect(t.captures[0]).toMatchObject({ source: 'job', location: 'bad.address' });
  });

  it('errors.deliver failing gives no capture (but still a span)', async () => {
    const t = setup();
    t.jobs.register(failing('errors.deliver', () => new PermanentJobError('sink down')));
    await enqueue(t.jobs, 'errors.deliver');
    await t.run();
    expect(t.sink.spans[0]?.attributes['app.job.outcome']).toBe('failed');
    expect(t.captures).toHaveLength(0);
  });

  it('a success is `ok`, unset in status, and the job sees the span ids', async () => {
    const t = setup();
    let seen: { traceId?: string; spanId?: string } = {};
    t.jobs.register(
      defineJob<undefined>({
        kind: 'fine',
        parse: () => undefined,
        run: async (_p, ctx) => {
          seen = { traceId: ctx.traceId, spanId: ctx.spanId };
        },
      }),
    );
    await enqueue(t.jobs, 'fine');
    await t.run();
    const [span] = t.sink.spans;
    expect(span?.attributes['app.job.outcome']).toBe('ok');
    expect(span?.status).toBe('unset');
    expect(seen).toEqual({ traceId: span?.traceId, spanId: span?.spanId });
    expect(t.captures).toHaveLength(0);
  });

  it('the job service log lines carry traceId', async () => {
    const t = setup();
    t.jobs.register(failing('x', () => new Error('e')));
    await enqueue(t.jobs, 'x', 2);
    await t.run();
    const line = t.logs.find((l) => l.m === 'job failed, will retry');
    expect(line?.traceId).toBe(t.sink.spans[0]?.traceId);
    expect(line?.spanId).toBe(t.sink.spans[0]?.spanId);
  });

  it('a kind nobody registered is `unknown` on the span and in the capture', async () => {
    const t = setup();
    await enqueue(t.jobs, 'no.such@kind');
    await t.run();
    const [span] = t.sink.spans;
    expect(span?.name).toBe('job unknown');
    expect(span?.attributes['app.job.kind']).toBe('unknown');
    expect(t.captures[0]).toMatchObject({ location: 'unknown' });
  });

  it('a timeout is the outcome `timeout`', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.jobs.register(
        defineJob<undefined>({
          kind: 'slow',
          parse: () => undefined,
          timeoutMs: 50,
          run: () => new Promise<void>(() => undefined),
        }),
      );
      await enqueue(t.jobs, 'slow');
      const p = t.jobs.tick();
      await p;
      await vi.advanceTimersByTimeAsync(60);
      // the handler never settles: the lease would end the wait; stop() keeps the test short
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await t.jobs.idle();
      expect(t.sink.spans[0]?.attributes['app.job.outcome']).toBe('timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('without a tracer nothing is recorded and failures still retry', async () => {
    const t = setup(false);
    t.jobs.register(failing('plain', () => new Error('e')));
    await enqueue(t.jobs, 'plain', 2);
    await t.run();
    await t.run();
    expect(t.sink.spans).toHaveLength(0);
    // `errors` alone still captures a dead job, without ids
    expect(t.captures).toHaveLength(1);
    expect(t.captures[0]).toMatchObject({ source: 'job', traceId: null });
  });
});
