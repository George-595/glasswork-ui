import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_TARGETS } from '../src/db/test-databases.ts';
import { type Harness, notes, person, startHarness } from './agent-harness.ts';

/* A fake agent, end to end, on every database the environment provides: it finds the sign-in
   from the 401, is approved by a person, lists tools, is refused a write, is granted it, runs
   it, refreshes, is cut off on replay, on revoke, and when the person's connections all end. */

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`agent access end to end on ${target.driver}`, () => {
    let h: Harness;
    const alice = person('alice');
    beforeAll(async () => {
      h = await startHarness(target);
      notes.clear();
      notes.set('n1', 'First');
    });
    afterAll(async () => {
      await h.close();
    });

    it('is told where to sign in by a 401, and finds both metadata documents', async () => {
      const res = await fetch(h.mcpUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(401);
      const challenge = res.headers.get('www-authenticate') ?? '';
      const url = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? '';
      expect(url).toBe(`${h.origin}/.well-known/oauth-protected-resource/api/mcp`);
      const resource = (await (await fetch(url)).json()) as Record<string, unknown>;
      expect(resource).toMatchObject({
        resource: h.mcpUrl,
        authorization_servers: [h.origin],
      });
      const server = (await (
        await fetch(`${h.origin}/.well-known/oauth-authorization-server`)
      ).json()) as Record<string, unknown>;
      expect(server).toMatchObject({
        authorization_endpoint: `${h.origin}/oauth/authorize`,
        token_endpoint: `${h.origin}/oauth/token`,
        code_challenge_methods_supported: ['S256'],
      });
      expect((await fetch(`${h.origin}/.well-known/oauth-protected-resource`)).status).toBe(200);
    });

    it('signs in, reads, is refused a write, is granted it, runs it, and the audit shows all of it', async () => {
      const s = await h.signIn(alice);
      expect(s.access.startsWith('test_at_')).toBe(true);
      expect(s.refresh.startsWith('test_rt_')).toBe(true);

      const tools = (await h.rpc(s.access, 'tools/list')).json.result.tools as {
        name: string;
        description: string;
      }[];
      expect(tools.map((t) => t.name)).toEqual(['list_notes', 'rename_note']);
      expect(tools[1]?.description).toMatch(/Not allowed yet/);

      const read = await h.rpc(s.access, 'tools/call', { name: 'list_notes', arguments: {} });
      expect(read.json.result.structuredContent).toEqual({ notes: [{ id: 'n1', title: 'First' }] });

      const refused = await h.rpc(s.access, 'tools/call', {
        name: 'rename_note',
        arguments: { id: 'n1', title: 'Agent' },
      });
      expect(refused.json.result.isError).toBe(true);
      expect(notes.get('n1')).toBe('First');

      expect(await h.store.grantWrite(s.connectionId, 'rename_note', { userId: alice.id })).toBe(
        true,
      );
      const ran = await h.rpc(s.access, 'tools/call', {
        name: 'rename_note',
        arguments: { id: 'n1', title: 'Agent' },
      });
      expect(ran.json.result.structuredContent).toMatchObject({ title: 'Agent', actor: 'agent' });
      expect(notes.get('n1')).toBe('Agent');

      const audit = await h.store.recentAudit(alice.id);
      expect(audit.map((a) => [a.action, a.outcome, a.code])).toEqual([
        ['rename_note', 'ok', null],
        ['rename_note', 'refused', 'not_granted'],
        ['list_notes', 'ok', null],
      ]);
      expect(audit.every((a) => a.connectionId === s.connectionId)).toBe(true);

      // taking the grant away works on the next call
      await h.store.revokeWrite(s.connectionId, 'rename_note', { userId: alice.id });
      const again = await h.rpc(s.access, 'tools/call', {
        name: 'rename_note',
        arguments: { id: 'n1', title: 'Z' },
      });
      expect(again.json.result.isError).toBe(true);
    });

    it('rotates a refresh token, and showing the old one again revokes the whole family', async () => {
      const s = await h.signIn(alice);
      const refresh = async (token: string) =>
        h.form('/oauth/token', {
          grant_type: 'refresh_token',
          refresh_token: token,
          client_id: s.clientId,
        });
      const next = (await (await refresh(s.refresh)).json()) as {
        access_token: string;
        refresh_token: string;
      };
      expect(next.refresh_token).not.toBe(s.refresh);
      expect((await h.rpc(next.access_token, 'tools/list')).status).toBe(200);

      const replay = await refresh(s.refresh);
      expect(replay.status).toBe(400);
      expect(await replay.json()).toMatchObject({ error: 'invalid_grant' });
      // the family is dead: the new pair too
      expect((await h.rpc(next.access_token, 'tools/list')).status).toBe(401);
      expect((await refresh(next.refresh_token)).status).toBe(400);
    });

    it('ends access when the token is revoked (RFC 7009), whatever it was', async () => {
      const s = await h.signIn(alice);
      expect((await h.rpc(s.access, 'tools/list')).status).toBe(200);
      const res = await h.form('/oauth/revoke', { token: s.access, client_id: s.clientId });
      expect(res.status).toBe(200);
      expect((await h.rpc(s.access, 'tools/list')).status).toBe(401);
      expect((await h.form('/oauth/revoke', { token: 'unknown' })).status).toBe(200);
      expect((await h.form('/oauth/revoke', {})).status).toBe(200);
    });

    it('ends access when the person revokes the connection in the app', async () => {
      const s = await h.signIn(alice);
      expect(await h.store.revokeConnection(s.connectionId, { userId: alice.id })).toBe(true);
      expect((await h.rpc(s.access, 'tools/list')).status).toBe(401);
      const refreshed = await h.form('/oauth/token', {
        grant_type: 'refresh_token',
        refresh_token: s.refresh,
        client_id: s.clientId,
      });
      expect(refreshed.status).toBe(400);
    });

    it('ends every connection of a person at once, as a password change does', async () => {
      const bob = person('bob');
      const a = await h.signIn(bob);
      const b = await h.signIn(bob);
      const carol = person('carol');
      const other = await h.signIn(carol);
      expect(await h.store.revokeAllForUser(bob.id, 'password_changed')).toBe(2);
      expect((await h.rpc(a.access, 'tools/list')).status).toBe(401);
      expect((await h.rpc(b.access, 'tools/list')).status).toBe(401);
      expect((await h.rpc(other.access, 'tools/list')).status).toBe(200);
    });

    it('stops an agent whose person was suspended or deleted, and caps a role read again', async () => {
      const dave = person('dave', 'admin');
      const s = await h.signIn(dave);
      h.users.set('dave', person('dave', 'viewer'));
      const tools = (await h.rpc(s.access, 'tools/list')).json.result.tools as { name: string }[];
      expect(tools.map((t) => t.name)).toEqual(['list_notes']); // the role was read again
      h.users.set('dave', null);
      expect((await h.rpc(s.access, 'tools/list')).status).toBe(401);
    });

    it('limits calls per minute across the database', async () => {
      const limited = await startHarness(target, { callsPerMinute: 3 });
      try {
        const s = await limited.signIn(person('erin'));
        const codes: number[] = [];
        for (let i = 0; i < 5; i++) codes.push((await limited.rpc(s.access, 'tools/list')).status);
        expect(codes).toEqual([200, 200, 200, 429, 429]);
        limited.advance(61_000);
        expect((await limited.rpc(s.access, 'tools/list')).status).toBe(200);
      } finally {
        await limited.close();
      }
    });
  });
}
