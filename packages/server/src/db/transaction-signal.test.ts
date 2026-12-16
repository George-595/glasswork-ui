import { describe, expect, it } from 'vitest';
import { createTxGuard } from './transaction-signal.ts';

describe('createTxGuard', () => {
  it('never starts the work when the signal aborted before it (say, during BEGIN)', async () => {
    const c = new AbortController();
    const guard = createTxGuard(c.signal);
    c.abort(new Error('during begin'));
    let started = false;
    await expect(
      guard.run(async () => {
        started = true;
      }),
    ).rejects.toThrow('during begin');
    expect(started).toBe(false);
  });

  it('rejects at once on an abort while the work runs, and a later rejection of the work is handled', async () => {
    const c = new AbortController();
    const guard = createTxGuard(c.signal);
    const run = guard.run(
      () => new Promise<never>((_, reject) => setTimeout(() => reject(new Error('late')), 5)),
    );
    c.abort(new Error('stop'));
    await expect(run).rejects.toThrow('stop');
    await new Promise((r) => setTimeout(r, 10));
    guard.end();
  });
});
