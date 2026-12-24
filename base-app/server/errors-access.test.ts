/* S1 (kit 1.0.64 review): the Errors page's three actions are the person's own. An admin's
   in-app assistant is never offered them (it could read every group, or mute an alert), and a
   viewer or an editor is refused. (The MCP side is in agent-access.e2e.test.ts.) */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assistantRegistry } from './services/actions/define.ts';
import { addEditor, startTestApp, type TestApp, VIEWER_EMAIL, VIEWER_PASSWORD } from './testing.ts';

const NAMES = ['list_errors', 'get_error', 'set_error_status'];
const FP = 'a'.repeat(32);

let app: TestApp;
let editorLogin: [email: string, password: string];
beforeAll(async () => {
  app = await startTestApp();
  editorLogin = await addEditor(app);
});
afterAll(() => app.close());

const call: TestApp['call'] = (...args) => app.call(...args);

describe('the Errors actions are not for models', () => {
  it('an admin has them, the assistant is offered none of them, and cannot run one', async () => {
    const admin = { id: 'u', name: 'A', email: 'a@example.test', role: 'admin' as const };
    expect(app.services.actions.list(admin).map((a) => a.name)).toEqual(
      expect.arrayContaining(NAMES),
    );
    const assistant = assistantRegistry(app.services.actions);
    const offered = assistant.list(admin).map((a) => a.name);
    for (const name of NAMES) {
      expect(offered).not.toContain(name);
      await expect(
        assistant.run(
          { user: admin, ip: '127.0.0.1', now: new Date(), actor: { kind: 'person' } },
          name,
          { fingerprint: FP, from: 'open', to: 'muted' },
        ),
      ).rejects.toMatchObject({ code: 'unknown_action' });
    }
  });

  it('a viewer and an editor are refused on all three routes (403)', async () => {
    const viewer = await app.signIn(VIEWER_EMAIL, VIEWER_PASSWORD);
    const editor = await app.signIn(...editorLogin);
    for (const cookie of [viewer, editor]) {
      expect((await call('GET', '/api/admin/errors', cookie)).status).toBe(403);
      expect((await call('GET', `/api/admin/errors/${FP}`, cookie)).status).toBe(403);
      expect(
        (
          await call('POST', `/api/admin/errors/${FP}/status`, cookie, {
            from: 'open',
            to: 'muted',
          })
        ).status,
      ).toBe(403);
    }
    expect((await call('GET', '/api/admin/errors', await app.signIn())).status).toBe(200);
  });
});
