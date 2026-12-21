import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { introspect } from '../db/introspect.ts';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import type { Principal } from '../http/types.ts';
import { newId } from '../ids.ts';
import { sha256Hex } from './hash.ts';
import { SERVER_MIGRATIONS } from './migrations.ts';
import { oauthStore } from './oauth-store.ts';
import { createAgentStore } from './store.ts';

/* The agent tables and the store on every database the environment provides: SQLite always,
   Postgres and MySQL when TEST_POSTGRES_URL / TEST_MYSQL_URL are set. */

const APP = [
  {
    id: '001_app',
    up: () => ['CREATE TABLE app_things (id VARCHAR(36) NOT NULL, PRIMARY KEY (id))'],
  },
];
const SETS = [
  { namespace: 'app', migrations: APP },
  { namespace: 'server', migrations: SERVER_MIGRATIONS },
];

const T0 = new Date('2026-12-16T10:00:00.000Z');
const plus = (ms: number) => new Date(T0.getTime() + ms);
const DAY = 86_400_000;

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`agent store on ${target.driver}`, () => {
    let t: TestDb;
    let clock = T0;
    const users = new Map<string, Principal | null>();
    const person = (id: string, role = 'editor'): Principal => ({
      id,
      name: id,
      email: `${id}@example.test`,
      role,
    });
    const store = () =>
      createAgentStore({
        db: t.db,
        loadUser: async (id) => users.get(id) ?? null,
        now: () => clock,
        callsPerMinute: 5,
        resource: 'https://app.example/api/mcp',
      });

    beforeAll(async () => {
      t = await openTestDb(target, { migrations: SETS });
    });
    afterAll(async () => {
      await t.close();
    });

    /** A live connection with an access token, as the sign-in would leave them. */
    async function seed(userId: string, opts: { expiresAt?: Date; resource?: string } = {}) {
      const repo = oauthStore(t.db);
      const connectionId = newId();
      const token = `tok_${newId()}`;
      await repo.insertConnection(
        {
          id: connectionId,
          userId,
          clientId: 'https://client.example/c.json',
          clientName: 'Client',
          label: 'My client',
          expiresAt: opts.expiresAt ?? plus(90 * DAY),
        },
        clock,
      );
      await repo.insertToken(
        {
          id: newId(),
          tokenHash: sha256Hex(token),
          kind: 'access',
          familyId: newId(),
          codeId: newId(),
          connectionId,
          userId,
          clientId: 'https://client.example/c.json',
          resource: opts.resource ?? 'https://app.example/api/mcp',
          expiresAt: plus(3600_000),
        },
        clock,
      );
      return { connectionId, token };
    }

    it('creates the tables beside the app set, and migrating again changes nothing', async () => {
      const tables = (await introspect(t.db)).map((x) => x.name);
      for (const name of [
        'agent_clients',
        'agent_auth_requests',
        'agent_codes',
        'agent_tokens',
        'agent_connections',
        'agent_write_grants',
        'agent_audit',
        'agent_rate',
        'app_things',
      ]) {
        expect(tables).toContain(name);
      }
      expect(await migrate(t.db, SETS)).toEqual([]);
      const ids = (await t.db.query<{ id: string }>('SELECT id FROM schema_migrations')).map(
        (r) => r.id,
      );
      expect(ids).toContain('001_app');
      expect(ids).toContain('server:001_agent_access');
      expect(ids).toContain('server:002_agent_role_cap');
    });

    it("names no foreign key to the app's users table", async () => {
      for (const table of await introspect(t.db)) {
        if (!table.name.startsWith('agent_')) continue;
        for (const fk of table.foreignKeys) expect(fk.refTable).toMatch(/^agent_/);
      }
    });

    it('authenticates a live token as the person, with the role read again each time', async () => {
      users.set('u-auth', person('u-auth', 'editor'));
      const { token, connectionId } = await seed('u-auth');
      const s = store();
      const first = await s.authenticate(token);
      expect(first?.principal.role).toBe('editor');
      expect(first?.connection).toEqual({
        id: connectionId,
        clientName: 'My client',
        roleCap: null,
      });
      users.set('u-auth', person('u-auth', 'viewer'));
      expect((await s.authenticate(token))?.principal.role).toBe('viewer');
    });

    it('will not exist without an audience, so the check cannot be skipped', () => {
      const bare = { db: t.db, loadUser: async () => null } as unknown as Parameters<
        typeof createAgentStore
      >[0];
      expect(() => createAgentStore(bare)).toThrow(/resource/);
      expect(() => createAgentStore({ ...bare, resource: '' })).toThrow(/resource/);
    });

    it('refuses an unknown, expired or wrong-audience token and a person who is gone', async () => {
      const s = store();
      expect(await s.authenticate('')).toBeNull();
      expect(await s.authenticate('nope')).toBeNull();

      users.set('u-gone', person('u-gone'));
      const gone = await seed('u-gone');
      users.set('u-gone', null);
      expect(await s.authenticate(gone.token)).toBeNull();

      users.set('u-aud', person('u-aud'));
      const aud = await seed('u-aud', { resource: 'https://other.example/api/mcp' });
      expect(await s.authenticate(aud.token)).toBeNull();

      users.set('u-exp', person('u-exp'));
      const exp = await seed('u-exp');
      clock = plus(2 * 3600_000);
      expect(await s.authenticate(exp.token)).toBeNull();
      clock = T0;
    });

    it('stops a connection that is revoked or past its own end, though its token is fresh', async () => {
      const s = store();
      users.set('u-conn', person('u-conn'));
      const a = await seed('u-conn');
      expect(await s.authenticate(a.token)).not.toBeNull();
      expect(await s.revokeConnection(a.connectionId, { userId: 'u-conn' })).toBe(true);
      expect(await s.authenticate(a.token)).toBeNull();

      const b = await seed('u-conn', { expiresAt: plus(1000) });
      expect(await s.authenticate(b.token)).not.toBeNull();
      clock = plus(2000);
      expect(await s.authenticate(b.token)).toBeNull();
      clock = T0;
    });

    it("lets a person revoke their own connection and an admin anyone's, once", async () => {
      const s = store();
      const mine = await seed('u-own');
      const theirs = await seed('u-other');
      expect(await s.revokeConnection(theirs.connectionId, { userId: 'u-own' })).toBe(false);
      expect(await s.revokeConnection(mine.connectionId, { userId: 'u-own' })).toBe(true);
      expect(await s.revokeConnection(mine.connectionId, { userId: 'u-own' })).toBe(false);
      expect(
        await s.revokeConnection(theirs.connectionId, { userId: 'u-admin', isAdmin: true }),
      ).toBe(true);
      const [row] = await s.listConnections('u-other');
      expect(row).toMatchObject({ state: 'revoked', revokedReason: 'admin' });
      const [own] = await s.listConnections('u-own');
      expect(own).toMatchObject({ state: 'revoked', revokedReason: 'person' });
    });

    it('ends every live connection of a person at once', async () => {
      const s = store();
      users.set('u-all', person('u-all'));
      const a = await seed('u-all');
      const b = await seed('u-all');
      const other = await seed('u-keep');
      users.set('u-keep', person('u-keep'));
      expect(await s.revokeAllForUser('u-all', 'password_changed')).toBe(2);
      expect(await s.authenticate(a.token)).toBeNull();
      expect(await s.authenticate(b.token)).toBeNull();
      expect(await s.authenticate(other.token)).not.toBeNull();
      expect(await s.revokeAllForUser('u-all', 'again')).toBe(0);
      expect((await s.listConnections('u-all')).map((c) => c.revokedReason)).toEqual([
        'password_changed',
        'password_changed',
      ]);
    });

    it('grants writes to the owner only, once per action, and takes them back', async () => {
      const s = store();
      const { connectionId } = await seed('u-grant');
      expect(await s.grants.allows(connectionId, 'rename_note')).toBe(false);
      expect(await s.grantWrite(connectionId, 'rename_note', { userId: 'u-else' })).toBe(false);
      expect(
        await s.grantWrite(connectionId, 'rename_note', { userId: 'u-admin', isAdmin: true }),
      ).toBe(false);
      expect(await s.grantWrite(connectionId, 'rename_note', { userId: 'u-grant' })).toBe(true);
      expect(await s.grantWrite(connectionId, 'rename_note', { userId: 'u-grant' })).toBe(true); // again: no duplicate
      expect(await s.grantWrite(connectionId, 'add_note', { userId: 'u-grant' })).toBe(true);
      expect(await s.grants.allows(connectionId, 'rename_note')).toBe(true);
      expect((await s.listGrants(connectionId)).map((g) => [g.action, g.grantedBy])).toEqual([
        ['add_note', 'u-grant'],
        ['rename_note', 'u-grant'],
      ]);
      expect(await s.revokeWrite(connectionId, 'rename_note', { userId: 'u-else' })).toBe(false);
      expect(await s.revokeWrite(connectionId, 'rename_note', { userId: 'u-grant' })).toBe(true);
      expect(await s.revokeWrite(connectionId, 'rename_note', { userId: 'u-grant' })).toBe(false);
      expect(await s.grants.allows(connectionId, 'rename_note')).toBe(false);
    });

    it("sets a connection's role cap for its own person only, and authenticate returns it", async () => {
      users.set('u-cap', person('u-cap', 'admin'));
      const s = store();
      const { connectionId, token } = await seed('u-cap');
      expect((await s.connection(connectionId))?.roleCap).toBeNull();
      expect(await s.setRoleCap({ connectionId, userId: 'u-other', roleCap: 'admin' })).toBe(false);
      expect((await s.connection(connectionId))?.roleCap).toBeNull();
      expect(await s.setRoleCap({ connectionId, userId: 'u-cap', roleCap: 'admin' })).toBe(true);
      expect((await s.authenticate(token))?.connection.roleCap).toBe('admin');
      expect((await s.listConnections('u-cap'))[0]?.roleCap).toBe('admin');
      expect(await s.setRoleCap({ connectionId, userId: 'u-cap', roleCap: null })).toBe(true);
      expect((await s.authenticate(token))?.connection.roleCap).toBeNull();
    });

    it('will not set a cap on a revoked or ended connection, or on one that is not there', async () => {
      const s = store();
      const revoked = await seed('u-cap2');
      await s.revokeConnection(revoked.connectionId, { userId: 'u-cap2' });
      expect(
        await s.setRoleCap({
          connectionId: revoked.connectionId,
          userId: 'u-cap2',
          roleCap: 'admin',
        }),
      ).toBe(false);
      const ended = await seed('u-cap2', { expiresAt: plus(-DAY) });
      expect(
        await s.setRoleCap({
          connectionId: ended.connectionId,
          userId: 'u-cap2',
          roleCap: 'admin',
        }),
      ).toBe(false);
      expect(await s.setRoleCap({ connectionId: 'nope', userId: 'u-cap2', roleCap: 'admin' })).toBe(
        false,
      );
    });

    it('shortens a connection with expiresAt and never lengthens it', async () => {
      const s = store();
      const { connectionId } = await seed('u-cap3', { expiresAt: plus(90 * DAY) });
      const set = (expiresAt: Date) =>
        s.setRoleCap({ connectionId, userId: 'u-cap3', roleCap: 'admin', expiresAt });
      expect(await set(plus(14 * DAY))).toBe(true);
      expect((await s.connection(connectionId))?.expiresAt).toBe(plus(14 * DAY).toISOString());
      // a later date never lengthens it; the cap is still set
      expect(await set(plus(30 * DAY))).toBe(true);
      expect((await s.connection(connectionId))?.expiresAt).toBe(plus(14 * DAY).toISOString());
      // already short: lowering the cap without an expiry leaves it alone
      expect(await s.setRoleCap({ connectionId, userId: 'u-cap3', roleCap: null })).toBe(true);
      const after = await s.connection(connectionId);
      expect(after?.expiresAt).toBe(plus(14 * DAY).toISOString());
      expect(after?.roleCap).toBeNull();
    });

    it('will not grant on a connection that is revoked', async () => {
      const s = store();
      const { connectionId } = await seed('u-dead');
      await s.revokeConnection(connectionId, { userId: 'u-dead' });
      expect(await s.grantWrite(connectionId, 'x', { userId: 'u-dead' })).toBe(false);
    });

    it('writes the audit row before the run and completes it once', async () => {
      const s = store();
      const { connectionId } = await seed('u-audit');
      const id = await s.audit.start({
        connectionId,
        userId: 'u-audit',
        action: 'rename_note',
        effect: 'write',
        input: '{"id":"n1"}',
        at: clock,
      });
      expect((await s.recentAudit('u-audit'))[0]).toMatchObject({
        outcome: null,
        action: 'rename_note',
      });
      await s.audit.finish(id, 'ok', 12.4);
      await s.audit.finish(id, 'error', 99, 'late');
      const [row] = await s.recentAudit('u-audit');
      expect(row).toMatchObject({
        outcome: 'ok',
        durationMs: 12,
        code: null,
        input: '{"id":"n1"}',
      });
    });

    it("lists the audit newest first, only the person's own, within a cap", async () => {
      const s = store();
      const { connectionId } = await seed('u-list');
      for (let i = 0; i < 4; i++) {
        await s.audit.start({
          connectionId,
          userId: 'u-list',
          action: `a${i}`,
          effect: 'read',
          input: 'h',
          at: plus(i * 1000),
        });
      }
      expect((await s.recentAudit('u-list', 3)).map((r) => r.action)).toEqual(['a3', 'a2', 'a1']);
      expect(await s.recentAudit('nobody')).toEqual([]);
    });

    it('counts calls per minute in the database, without losing any under concurrency', async () => {
      const s = store();
      const id = newId();
      const seq = [];
      for (let i = 0; i < 7; i++) seq.push(await s.limit(id));
      expect(seq).toEqual([true, true, true, true, true, false, false]);
      clock = plus(61_000); // a new window
      expect(await s.limit(id)).toBe(true);
      clock = T0;

      const busy = newId();
      const results = await Promise.all(Array.from({ length: 20 }, () => s.limit(busy)));
      expect(results.filter(Boolean).length).toBeLessThanOrEqual(5);
      const [row] = await t.db.query<{ calls: number | string }>(
        'SELECT calls FROM agent_rate WHERE connection_id = ?',
        [busy],
      );
      expect(Number(row?.calls)).toBe(20); // every call counted
    });

    it('sweeps what is past its time and nothing else', async () => {
      const s = store();
      const old = await seed('u-sweep', { expiresAt: plus(DAY) });
      const live = await seed('u-sweep-live');
      const audit = (at: Date) =>
        s.audit.start({
          connectionId: live.connectionId,
          userId: 'u-sweep-live',
          action: 'x',
          effect: 'read',
          input: 'h',
          at,
        });
      await audit(plus(-100 * DAY));
      await audit(plus(-1 * DAY));
      const repo = oauthStore(t.db);
      await repo.insertRequest(
        {
          id: newId(),
          clientId: 'c',
          clientName: 'C',
          redirectUri: 'http://127.0.0.1/cb',
          state: null,
          codeChallenge: 'x'.repeat(43),
          resource: null,
          expiresAt: plus(600_000),
        },
        clock,
      );
      const result = await s.sweep(plus(10 * DAY));
      expect(result.connections).toBeGreaterThanOrEqual(1);
      expect(result.audit).toBeGreaterThanOrEqual(1);
      expect(result.requests).toBeGreaterThanOrEqual(1);
      expect(
        (await s.listConnections('u-sweep')).find((c) => c.id === old.connectionId),
      ).toBeUndefined();
      // the old connection's token went with it
      expect(await repo.tokenByHash(sha256Hex(old.token))).toBeNull();
      // a week-old audit row stays, a hundred-day-old one is gone
      expect((await s.recentAudit('u-sweep-live')).length).toBe(1);
    });

    it('forgets a deleted person: connections, grants, tokens, requests and audit', async () => {
      const s = store();
      const { connectionId, token } = await seed('u-forget');
      await s.grantWrite(connectionId, 'a', { userId: 'u-forget' });
      await s.audit.start({
        connectionId,
        userId: 'u-forget',
        action: 'a',
        effect: 'write',
        input: '{}',
        at: clock,
      });
      await s.forgetUser('u-forget');
      expect(await s.listConnections('u-forget')).toEqual([]);
      expect(await s.listGrants(connectionId)).toEqual([]);
      expect(await s.recentAudit('u-forget')).toEqual([]);
      expect(await oauthStore(t.db).tokenByHash(sha256Hex(token))).toBeNull();
    });
  });
}
