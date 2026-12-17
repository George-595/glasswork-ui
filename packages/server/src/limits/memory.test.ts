import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './counter.ts';
import { bucketOf } from './keys.ts';
import { memoryRateStore } from './memory.ts';

const T0 = new Date('2026-12-16T10:00:00.000Z');
const clock = () => {
  let t = T0.getTime();
  return { now: () => new Date(t), tick: (ms: number) => (t += ms) };
};

describe('createRateLimiter', () => {
  it('caps recorded keys, evicting the least recently recorded key', () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000, maxKeys: 2, now: () => T0 });
    limiter.record('first');
    limiter.hit('second');
    limiter.record('first');
    limiter.record('third');

    expect(limiter.blocked('second')).toBe(false);
    expect(limiter.blocked('first')).toBe(true);
    expect(limiter.blocked('third')).toBe(true);
  });
});

describe('memoryRateStore', () => {
  it('admits up to max in the window, refuses the next and keeps nothing for it', async () => {
    const c = clock();
    const s = memoryRateStore({ now: c.now });
    expect(await s.hit('login', 'a@x.test', 2, 60_000)).not.toBeNull();
    expect(await s.hit('login', 'a@x.test', 2, 60_000)).not.toBeNull();
    expect(await s.hit('login', 'a@x.test', 2, 60_000)).toBeNull();
    c.tick(61_000); // the refused attempt left nothing: the window empties
    expect(await s.hit('login', 'a@x.test', 2, 60_000)).not.toBeNull();
  });

  it('keeps names and keys apart, and undo and clear give the count back', async () => {
    const s = memoryRateStore();
    const h = await s.hit('login', 'k', 1, 60_000);
    expect(await s.hit('login', 'k', 1, 60_000)).toBeNull();
    expect(await s.hit('login', 'other', 1, 60_000)).not.toBeNull();
    expect(await s.hit('token', 'k', 1, 60_000)).not.toBeNull();
    await h?.undo();
    expect(await s.hit('login', 'k', 1, 60_000)).not.toBeNull();
    await s.clear('login', 'k');
    expect(await s.hit('login', 'k', 1, 60_000)).not.toBeNull();
  });

  it('sweep drops what is older than the longest window and reports how many', async () => {
    const c = clock();
    const s = memoryRateStore({ now: c.now });
    await s.hit('a', 'k1', 5, 60_000);
    await s.hit('a', 'k1', 5, 60_000);
    c.tick(25 * 3_600_000);
    await s.hit('a', 'k2', 5, 60_000);
    expect(await s.sweep(c.now())).toBe(2);
    expect(await s.sweep(c.now())).toBe(0);
  });

  it('caps the number of buckets, oldest first', async () => {
    const s = memoryRateStore({ maxKeys: 2 });
    await s.hit('a', '1', 1, 60_000);
    await s.hit('a', '2', 1, 60_000);
    await s.hit('a', '3', 1, 60_000);
    expect(await s.hit('a', '1', 1, 60_000)).not.toBeNull(); // evicted, so counted afresh
    expect(await s.hit('a', '3', 1, 60_000)).toBeNull();
  });
});

describe('bucketOf', () => {
  it('is the name and 40 hex of the key, and holds neither an email nor an address', () => {
    const b = bucketOf('login.email', 'ada@example.test');
    expect(b).toMatch(/^login\.email\.[0-9a-f]{40}$/);
    expect(b).not.toContain('ada');
    expect(bucketOf('login.email', '203.0.113.5')).not.toContain('203');
    expect(bucketOf('login.email', 'ada@example.test')).toBe(b);
    expect(b.length).toBeLessThanOrEqual(100);
  });
  it('refuses a name that would not fit the column or is not a constant', () => {
    expect(() => bucketOf('x'.repeat(60), 'k')).toThrow(/rate limit name/);
    expect(() => bucketOf('has space', 'k')).toThrow(/rate limit name/);
    expect(() => bucketOf('', 'k')).toThrow(/rate limit name/);
  });
});
