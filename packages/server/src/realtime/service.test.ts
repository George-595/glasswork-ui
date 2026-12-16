import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import { PLATFORM_MIGRATIONS } from '../platform/index.ts';
import { createEventsService, createRealtimeHub, type EventSink } from './index.ts';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const sink = (): EventSink & { sent: string[] } => {
  const abort = new AbortController();
  const sent: string[] = [];
  return {
    sent,
    send: async (m) => void sent.push(String(m.event)),
    close: () => abort.abort(),
    get closed() {
      return abort.signal.aborted;
    },
    signal: abort.signal,
  };
};

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`events service (${target.driver})`, () => {
    let t: TestDb;
    beforeAll(async () => {
      t = await openTestDb(target, {});
      await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
      const now = new Date();
      for (const id of ['u1', 'u2']) {
        await t.db.execute(
          `INSERT INTO users (id, name, email, role, status, team, created_at, last_active_at, updated_at)
           VALUES (?, ?, ?, 'viewer', 'active', 'x', ?, ?, ?)`,
          [id, id, `${id}@example.test`, now, now, now],
        );
      }
      await t.db.execute(
        `INSERT INTO sessions (id, token_hash, user_id, created_at, last_seen_at, expires_at)
         VALUES ('sess1', ?, 'u1', ?, ?, ?)`,
        [sha('tok1'), now, now, new Date(now.getTime() + 3_600_000)],
      );
    });
    afterAll(async () => {
      await t.close();
    });

    it('connects a stream for its own session, which publishToSession then reaches', async () => {
      const hub = createRealtimeHub();
      const svc = createEventsService(t.db, { hub, authenticate: async () => ({}) });
      const s = sink();
      await svc.attach({ token: 'tok1', user: { id: 'u1', role: 'viewer' }, sink: s });
      expect(hub.count('u1')).toBe(1);
      hub.publishToSession('sess1', 'hello');
      expect(s.sent).toEqual(['ready', 'hello']);
      hub.close();
    });

    it("closes the stream for an unknown token or another user's token", async () => {
      const hub = createRealtimeHub();
      const svc = createEventsService(t.db, { hub, authenticate: async () => ({}) });
      const unknown = sink();
      await svc.attach({ token: 'nope', user: { id: 'u1', role: 'viewer' }, sink: unknown });
      const wrongUser = sink();
      await svc.attach({ token: 'tok1', user: { id: 'u2', role: 'viewer' }, sink: wrongUser });
      expect(unknown.closed && wrongUser.closed).toBe(true);
      expect(hub.count()).toBe(0);
      hub.close();
    });
  });
}
