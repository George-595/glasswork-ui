import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import { jobsRepository } from './jobs.ts';
import { PLATFORM_MIGRATIONS } from './migrations.ts';

/* claimNext (docs/SERVER-PLATFORM.md, J1): the next due job a worker may run, by exact kind and
   by `prefix:` match, claimed atomically. On every driver the environment provides. */

const NOW = new Date('2026-12-01T10:00:00.000Z');
const minute = (n: number): Date => new Date(NOW.getTime() + n * 60_000);

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`jobs.claimNext (${target.driver})`, () => {
    let t: TestDb;
    beforeAll(async () => {
      t = await openTestDb(target, {});
      await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
    });
    afterAll(async () => {
      await t.close();
    });

    let n = 0;
    const jobs = () => jobsRepository(t.db);
    /** Queues a job and returns its id. `at` minutes from NOW (negative = already due). */
    async function queue(kind: string, at = -1): Promise<string> {
      const id = `j${String(++n).padStart(4, '0')}`;
      await jobs().enqueue({
        id,
        kind,
        payload: '{}',
        runAt: minute(at),
        maxAttempts: 3,
        now: NOW,
      });
      return id;
    }
    const clear = () => t.db.execute('DELETE FROM jobs');
    const claim = (o: { kinds?: string[]; prefixes?: string[]; workerId?: string } = {}) =>
      jobs().claimNext({ workerId: o.workerId ?? 'w1', now: NOW, ...o });

    it('with no filter takes the oldest due job, counts the attempt and locks it for the worker', async () => {
      await clear();
      const later = await queue('mail:send', -1);
      const first = await queue('report', -5);
      await queue('future', 30);
      const got = await claim();
      expect(got).toMatchObject({
        id: first,
        kind: 'report',
        status: 'running',
        attempts: 1,
        lockedBy: 'w1',
      });
      expect((await claim())?.id).toBe(later);
      expect(await claim()).toBeNull(); // the future one is not due
    });

    it('kinds match exactly: "mail" is not "mail:send"', async () => {
      await clear();
      await queue('mail:send');
      const exact = await queue('mail');
      expect((await claim({ kinds: ['mail'] }))?.id).toBe(exact);
      expect(await claim({ kinds: ['mail'] })).toBeNull();
    });

    it('prefixes match "<prefix>:" and nothing else', async () => {
      await clear();
      await queue('mailer');
      await queue('mail');
      const a = await queue('mail:send');
      const b = await queue('mail:digest:weekly');
      await queue('other:mail:send');
      expect((await claim({ prefixes: ['mail'] }))?.id).toBe(a);
      expect((await claim({ prefixes: ['mail'] }))?.id).toBe(b);
      expect(await claim({ prefixes: ['mail'] })).toBeNull();
    });

    it('kinds and prefixes together are an OR', async () => {
      await clear();
      const a = await queue('report', -3);
      const b = await queue('mail:send', -2);
      await queue('other', -1);
      expect((await claim({ kinds: ['report'], prefixes: ['mail'] }))?.id).toBe(a);
      expect((await claim({ kinds: ['report'], prefixes: ['mail'] }))?.id).toBe(b);
      expect(await claim({ kinds: ['report'], prefixes: ['mail'] })).toBeNull();
    });

    it('an empty list matches nothing (a process that runs no kinds)', async () => {
      await clear();
      await queue('report');
      expect(await claim({ kinds: [] })).toBeNull();
      expect(await claim({ prefixes: [] })).toBeNull();
      expect(await claim({ kinds: [], prefixes: [] })).toBeNull();
      expect(await claim()).not.toBeNull();
    });

    it('LIKE wildcards in a prefix are literal', async () => {
      await clear();
      await queue('a1:x');
      await queue('a%:x');
      await queue('a_:x');
      const pct = await queue('a%:y');
      expect((await claim({ prefixes: ['a%'] }))?.kind).toBe('a%:x');
      expect((await claim({ prefixes: ['a%'] }))?.id).toBe(pct);
      expect(await claim({ prefixes: ['a%'] })).toBeNull();
      expect((await claim({ prefixes: ['a_'] }))?.kind).toBe('a_:x');
      expect(await claim({ prefixes: ['a_'] })).toBeNull();
    });

    it('matching is case-sensitive on every driver', async () => {
      await clear();
      await queue('Mail:send', -3);
      await queue('MAIL', -2);
      const ok = await queue('mail:send', -1);
      expect((await claim({ prefixes: ['mail'] }))?.id).toBe(ok);
      expect(await claim({ prefixes: ['mail'], kinds: ['mail'] })).toBeNull();
    });

    it('nextQueuedAt is the earliest queued run_at as an exact instant, or null', async () => {
      await clear();
      expect(await jobs().nextQueuedAt()).toBeNull();
      await queue('later', 30);
      await queue('sooner', 7);
      expect((await jobs().nextQueuedAt())?.toISOString()).toBe(minute(7).toISOString());
      const running = await queue('due', -1);
      expect((await claim())?.id).toBe(running); // running jobs do not count
      expect((await jobs().nextQueuedAt())?.toISOString()).toBe(minute(7).toISOString());
    });

    it('only a queued job is taken: running, finished and not-yet-due jobs are left alone', async () => {
      await clear();
      const id = await queue('report');
      expect((await claim())?.id).toBe(id);
      expect(await claim({ workerId: 'w2' })).toBeNull();
      await jobs().complete(id, { workerId: 'w1', attempt: 1 }, NOW);
      expect(await claim({ workerId: 'w2' })).toBeNull();
    });

    it('two workers claiming at once never take the same job', async () => {
      await clear();
      const ids = await Promise.all(Array.from({ length: 6 }, () => queue('mail:send')));
      const got = await Promise.all(
        Array.from({ length: 10 }, (_, i) => claim({ prefixes: ['mail'], workerId: `w${i}` })),
      );
      const taken = got.flatMap((j) => (j ? [j.id] : []));
      expect(taken.toSorted()).toEqual(ids.toSorted());
      expect(new Set(taken).size).toBe(6);
    });
  });
}
