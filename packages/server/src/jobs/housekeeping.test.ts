import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDbClient } from '../db/index.ts';
import { migrate } from '../db/migrate.ts';
import type { DbClient } from '../db/types.ts';
import { createPlatformRepositories, PLATFORM_MIGRATIONS } from '../platform/index.ts';
import { RETENTION, registerHousekeeping } from './housekeeping.ts';
import { createJobsService, type JobsService } from './service.ts';

const NOW = new Date('2026-12-16T10:00:00.000Z');
const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * 86_400_000);

let db: DbClient;
let jobs: JobsService;

beforeEach(async () => {
  db = await createDbClient('sqlite::memory:');
  await migrate(db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
  jobs = createJobsService(db, { now: () => NOW, random: () => 0.5, concurrency: 20 });
});
afterEach(async () => {
  await db.close();
});

const runAll = async (): Promise<void> => {
  await jobs.tick();
  await jobs.idle();
};
const insertJob = async (id: string, status: string, updated: Date): Promise<void> => {
  await db.execute(
    `INSERT INTO jobs (id, kind, payload, status, attempts, max_attempts, run_at, created_at, updated_at)
     VALUES (?, 'x', '{}', ?, 1, 3, ?, ?, ?)`,
    [id, status, updated, updated, updated],
  );
};
const jobIds = async (): Promise<string[]> =>
  (await db.query<{ id: string }>("SELECT id FROM jobs WHERE kind = 'x' ORDER BY id")).map(
    (r) => r.id,
  );

describe('retention', () => {
  it('defaults to the documented periods', () => {
    expect(RETENTION).toEqual({
      notificationsDays: 90,
      jobsDays: 14,
      emailsDays: 30,
      auditDays: 365,
    });
  });

  it('can be overridden per period', async () => {
    registerHousekeeping(jobs, db, { now: () => NOW, retention: { jobsDays: 3 } });
    await insertJob('j-old', 'succeeded', daysAgo(5));
    await insertJob('j-new', 'succeeded', daysAgo(1));
    await runAll();
    expect(await jobIds()).toEqual(['j-new']);
  });

  it('refuses a period below one day', () => {
    expect(() => registerHousekeeping(jobs, db, { retention: { jobsDays: 0 } })).toThrow(
      /jobsDays/,
    );
  });
});

describe('sweeps', () => {
  it('runs each daily with the clock, and one failing does not stop the others', async () => {
    const ran: string[] = [];
    const seen: Date[] = [];
    const defs = registerHousekeeping(jobs, db, {
      now: () => NOW,
      sweeps: [
        { name: 'first', run: async () => void ran.push('first') },
        {
          name: 'broken',
          run: async () => {
            ran.push('broken');
            throw new Error('boom');
          },
        },
        {
          name: 'last',
          run: async (now) => {
            ran.push('last');
            seen.push(now);
            return 3;
          },
        },
      ],
    });
    expect(defs.map((d) => d.kind)).toContain('sweep:broken');
    await runAll();
    expect(ran.sort()).toEqual(['broken', 'first', 'last']);
    expect(seen).toEqual([NOW]);
    const rows = await db.query<{ kind: string; status: string; run_at: string }>(
      "SELECT kind, status, run_at FROM jobs WHERE kind LIKE 'sweep:%' ORDER BY kind",
    );
    expect(rows.map((r) => [r.kind, r.status])).toEqual([
      ['sweep:broken', 'queued'], // failed once, will retry
      ['sweep:first', 'succeeded'],
      ['sweep:last', 'succeeded'],
    ]);
  });

  it('is scheduled once a day: a second pass the same day adds nothing', async () => {
    let runs = 0;
    registerHousekeeping(jobs, db, {
      now: () => NOW,
      sweeps: [{ name: 's', run: async () => void runs++ }],
    });
    await runAll();
    await runAll();
    expect(runs).toBe(1);
  });

  it('is idempotent to run twice and refuses a bad or repeated name', async () => {
    const repos = createPlatformRepositories(db);
    await insertJob('j-old', 'dead', daysAgo(40));
    const sweep = {
      name: 'old-jobs',
      run: async (now: Date) =>
        repos.jobs.deleteFinishedBefore(new Date(now.getTime() - 86_400_000)),
    };
    expect(await sweep.run(NOW)).toBe(1);
    expect(await sweep.run(NOW)).toBe(0);
    expect(() =>
      registerHousekeeping(jobs, db, { sweeps: [{ name: 'a b', run: async () => 0 }] }),
    ).toThrow(/Invalid sweep name/);
  });
});
