import { describe, expect, it } from 'vitest';
import { memorySink } from '../trace/sinks.ts';
import { createTracer } from '../trace/tracer.ts';
import { afterCommit, withAfterCommit } from './after-commit.ts';
import { openTestDb, TEST_TARGETS } from './test-databases.ts';
import { querySummary, tracedDb } from './traced.ts';

const make = () => {
  const sink = memorySink();
  const tracer = createTracer({ service: { name: 'test' }, sinks: [sink] });
  return { sink, tracer };
};

describe('querySummary', () => {
  const cases: Array<[string, string, string | undefined]> = [
    ['SELECT id, email FROM users WHERE id = ?', 'SELECT users', 'users'],
    ['select * from users u join sessions s on s.user_id = u.id', 'SELECT users', 'users'],
    [
      'INSERT INTO jobs (id, kind) VALUES (?, ?) ON CONFLICT (id) DO NOTHING',
      'INSERT jobs',
      'jobs',
    ],
    ['INSERT IGNORE INTO error_groups (id) VALUES (?)', 'INSERT error_groups', 'error_groups'],
    [
      'UPDATE error_groups SET count = count + 1 WHERE id = ?',
      'UPDATE error_groups',
      'error_groups',
    ],
    ['UPDATE OR IGNORE jobs SET x = 1', 'UPDATE jobs', 'jobs'],
    ['DELETE FROM sessions WHERE expires_at < ?', 'DELETE sessions', 'sessions'],
    ['WITH a AS (SELECT 1) SELECT * FROM a', 'WITH', undefined],
    ["SELECT 'a@b.example'", 'SELECT', undefined],
    ["SELECT 'x from secret_table'", 'SELECT', undefined],
    ['SELECT * FROM "users"', 'SELECT users', 'users'],
    ['SELECT * FROM `users` WHERE 1', 'SELECT users', 'users'],
    ['SELECT * FROM public.users', 'SELECT', undefined],
    ['SELECT * FROM "my users"', 'SELECT', undefined],
    ['SELECT * FROM (SELECT 1)', 'SELECT', undefined],
    ['  -- a@b.example\n  SELECT 1', 'SELECT', undefined],
    ['BEGIN', 'BEGIN', undefined],
    ['(SELECT 1)', 'QUERY', undefined],
  ];
  it.each(cases)('%s', (sql, summary, collection) => {
    const out = querySummary(sql);
    expect(out.summary).toBe(summary);
    expect(out.collection).toBe(collection);
    expect(out.operation).toBe(summary.split(' ')[0] as string);
  });
});

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`tracedDb on ${target.driver}`, () => {
    const system = { sqlite: 'sqlite', postgres: 'postgresql', mysql: 'mysql' }[target.driver];

    it('spans a query under the active span with identifier-only attributes', async () => {
      const t = await openTestDb(target);
      try {
        const { sink, tracer } = make();
        const db = tracedDb(t.db, tracer);
        await db.execute('CREATE TABLE things (id INT PRIMARY KEY, email VARCHAR(100))');
        await tracer.startActiveSpan('GET /x', { kind: 'server' }, async (root) => {
          await db.execute('INSERT INTO things (id, email) VALUES (?, ?)', [
            1,
            'secret@leak.example',
          ]);
          const rows = await db.query('SELECT id FROM things WHERE email = ?', [
            'secret@leak.example',
          ]);
          expect(rows).toHaveLength(1);
          const selected = sink.spans.find((s) => s.name === 'SELECT things');
          expect(selected).toMatchObject({
            kind: 'client',
            parentSpanId: root.spanContext().spanId,
            status: 'unset',
            attributes: {
              'db.system.name': system,
              'db.operation.name': 'SELECT',
              'db.collection.name': 'things',
              'db.query.summary': 'SELECT things',
            },
          });
        });
        expect(JSON.stringify(sink.spans)).not.toMatch(/leak\.example|WHERE|VALUES/);
        // the create ran outside any span: no span for it
        expect(sink.spans.some((s) => s.name.startsWith('CREATE'))).toBe(false);
      } finally {
        await t.close();
      }
    });

    it('a transaction is one internal span with its statements as children', async () => {
      const t = await openTestDb(target);
      try {
        const { sink, tracer } = make();
        const db = tracedDb(t.db, tracer);
        await db.execute('CREATE TABLE things (id INT PRIMARY KEY, name VARCHAR(50))');
        await tracer.startActiveSpan('POST /y', { kind: 'server' }, async () => {
          await db.transaction(async (tx) => {
            await tx.execute('INSERT INTO things (id, name) VALUES (?, ?)', [1, 'a']);
            await tx.query('SELECT id FROM things');
          });
        });
        const txSpan = sink.spans.find((s) => s.name === 'transaction');
        expect(txSpan?.kind).toBe('internal');
        const kids = sink.spans.filter((s) => s.parentSpanId === txSpan?.spanId);
        expect(kids.map((s) => s.name).toSorted()).toEqual(['INSERT things', 'SELECT things']);
        expect(txSpan?.parentSpanId).toBe(
          sink.spans.find((s) => s.name === 'POST /y')?.spanId ?? 'missing',
        );
      } finally {
        await t.close();
      }
    });

    it('a failing statement ends its span with status error, the type and the code', async () => {
      const t = await openTestDb(target);
      try {
        const { sink, tracer } = make();
        const db = tracedDb(t.db, tracer);
        await db.execute('CREATE TABLE things (id INT PRIMARY KEY)');
        await tracer.startActiveSpan('job x', {}, async () => {
          await db.execute('INSERT INTO things (id) VALUES (?)', [1]);
          await expect(db.execute('INSERT INTO things (id) VALUES (?)', [1])).rejects.toThrow(
            /query failed/,
          );
        });
        const failed = sink.spans.filter((s) => s.status === 'error');
        expect(failed.map((s) => s.name)).toContain('INSERT things');
        const span = failed.find((s) => s.name === 'INSERT things');
        expect(String(span?.attributes['error.type'])).toMatch(/^DbQueryError/);
        expect(JSON.stringify(span)).not.toMatch(/duplicate|UNIQUE constraint/i);
      } finally {
        await t.close();
      }
    });
  });
}

describe('tracedDb (SQLite)', () => {
  const sqlite = TEST_TARGETS[0];
  if (!sqlite) throw new Error('no sqlite target');

  it('top-level queries and transactions make no span', async () => {
    const t = await openTestDb(sqlite);
    try {
      const { sink, tracer } = make();
      const db = tracedDb(t.db, tracer);
      await db.execute('CREATE TABLE a (id INT)');
      await db.query('SELECT 1');
      await db.transaction(async (tx) => {
        await tx.execute('INSERT INTO a (id) VALUES (1)');
      });
      expect(sink.spans).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it('a rolled-back transaction ends its span with status error', async () => {
    const t = await openTestDb(sqlite);
    try {
      const { sink, tracer } = make();
      const db = tracedDb(t.db, tracer);
      await tracer.startActiveSpan('job y', {}, async () => {
        await expect(
          db.transaction(async () => {
            throw new Error('boom with a@b.example');
          }),
        ).rejects.toThrow('boom');
      });
      const tx = sink.spans.find((s) => s.name === 'transaction');
      expect(tx?.status).toBe('error');
      expect(JSON.stringify(sink.spans)).not.toContain('a@b.example');
    } finally {
      await t.close();
    }
  });

  it('keeps driver, ping, close and snapshotTo as the client has them', async () => {
    const t = await openTestDb(sqlite);
    try {
      const { tracer } = make();
      const db = tracedDb(t.db, tracer);
      expect(db.driver).toBe('sqlite');
      expect(typeof db.snapshotTo).toBe(t.db.snapshotTo ? 'function' : 'undefined');
      await expect(db.ping()).resolves.toHaveProperty('latencyMs');
    } finally {
      await t.close();
    }
  });

  it('withAfterCommit over tracedDb: a hook waits for the commit, traced or not', async () => {
    const t = await openTestDb(sqlite);
    try {
      const { tracer } = make();
      const db = withAfterCommit(tracedDb(t.db, tracer));
      await db.execute('CREATE TABLE h (id INT)');
      for (const traced of [false, true]) {
        const order: string[] = [];
        const run = () =>
          db.transaction(async (tx) => {
            await tx.execute('INSERT INTO h (id) VALUES (1)');
            afterCommit(tx, () => {
              order.push('hook');
            });
            await Promise.resolve();
            order.push('body done');
          });
        await (traced ? tracer.startActiveSpan('job z', {}, run) : run());
        expect(order).toEqual(['body done', 'hook']);
      }
      // a rolled-back transaction drops its hook
      let ran = false;
      await tracer.startActiveSpan('job z', {}, async () => {
        await expect(
          db.transaction(async (tx) => {
            afterCommit(tx, () => {
              ran = true;
            });
            throw new Error('no');
          }),
        ).rejects.toThrow('no');
      });
      await Promise.resolve();
      expect(ran).toBe(false);
    } finally {
      await t.close();
    }
  });
});
