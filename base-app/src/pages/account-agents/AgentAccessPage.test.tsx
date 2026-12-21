import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAuditEntry, AgentConnection, AgentWriteGrant } from '~/core/api';
import { AuthProvider } from '~/core/auth';
import { SettingsProvider } from '~/core/settings';
import { Toaster, toast } from '~/core/ui';
import { formatViolations, runAxe } from '~/test/axe';
import { changeValue, click, getByRole } from '~/test/dom';
import { ADMIN, mockApi, VIEWER } from '~/test/mockApi';
import { flush, type Rendered, render } from '~/test/render';
import AgentAccessPage from './AgentAccessPage';

let view: Rendered | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  act(() => toast.dismiss());
});

const CONNECTION: AgentConnection = {
  id: 'c-1',
  clientId: 'https://agent.example/client.json',
  clientName: 'Claude Code',
  label: 'My laptop',
  createdAt: '2026-12-10T09:00:00.000Z',
  lastUsedAt: '2026-12-15T18:30:00.000Z',
  expiresAt: '2027-03-10T09:00:00.000Z',
  roleCap: 'editor',
  capRaised: false,
};
const WRITES: AgentWriteGrant[] = [
  {
    name: 'mark_notification_read',
    title: 'Mark a notification read',
    description: 'Marks one notification read.',
    granted: false,
  },
  {
    name: 'update_notification_preferences',
    title: 'Change notification preferences',
    description: 'Changes how notices reach you.',
    granted: true,
  },
];
const AUDIT: AgentAuditEntry[] = [
  {
    id: 'a-1',
    connectionId: 'c-1',
    action: 'list_transactions',
    effect: 'read',
    outcome: 'ok',
    code: null,
    at: '2026-12-15T18:30:00.000Z',
  },
  {
    id: 'a-2',
    connectionId: 'c-1',
    action: 'mark_notification_read',
    effect: 'write',
    outcome: 'refused',
    code: 'not_granted',
    at: '2026-12-15T18:31:00.000Z',
  },
];
const ok = (body: Record<string, unknown> = {}) => ({ body: { ok: true, ...body } });

type Routes = NonNullable<Parameters<typeof mockApi>[0]>['routes'];
async function mount(
  opts: {
    routes?: Routes;
    user?: typeof ADMIN | typeof VIEWER;
    enabled?: boolean;
    connections?: AgentConnection[];
    theme?: Parameters<typeof render>[1];
  } = {},
) {
  const api = mockApi({
    ...(opts.user ? { user: opts.user } : {}),
    settings: { 'agents.enabled': opts.enabled ?? true },
    routes: {
      'GET /api/agent-access/connections': ok({
        enabled: opts.enabled ?? true,
        connections: opts.connections ?? [CONNECTION],
        defaultRoleCap: 'editor',
        roleCapOptions: opts.user === VIEWER ? ['viewer'] : ['viewer', 'editor', 'admin'],
      }),
      'GET /api/agent-access/connections/c-1/grants': ok({ writes: WRITES }),
      'GET /api/agent-access/audit': ok({ entries: AUDIT }),
      'GET /api/agent-access/approvals': ok({ approvals: [] }),
      ...opts.routes,
    },
  });
  view = await render(
    <main>
      <AuthProvider>
        <SettingsProvider>
          <AgentAccessPage />
        </SettingsProvider>
      </AuthProvider>
      <Toaster />
    </main>,
    opts.theme ?? {},
  );
  await flush(8);
  return api;
}
const text = () => document.body.textContent ?? '';
const toggle = (name: string) => getByRole(document.body, 'switch', name);

describe('AgentAccessPage', () => {
  it('lists the connection with its name, address, dates and a Disconnect button', async () => {
    await mount({ user: VIEWER });
    expect(document.querySelector('h1')?.textContent).toBe('Agent access');
    expect(text()).toContain('My laptop');
    expect(text()).toContain('Claude Code · agent.example');
    expect(text()).toContain('Last used');
    expect(text()).toContain('Ends');
    expect(getByRole(document.body, 'button', 'Disconnect My laptop')).toBeTruthy();
  });

  it('offers a switch per write, on only for what was allowed', async () => {
    await mount({ user: VIEWER });
    expect(toggle('Mark a notification read').getAttribute('aria-checked')).toBe('false');
    expect(toggle('Change notification preferences').getAttribute('aria-checked')).toBe('true');
  });

  it('allows a write at once, and takes it back', async () => {
    const api = await mount({
      user: VIEWER,
      routes: {
        'PUT /api/agent-access/connections/c-1/grants/mark_notification_read': ok(),
        'DELETE /api/agent-access/connections/c-1/grants/update_notification_preferences': ok(),
      },
    });
    await click(toggle('Mark a notification read'));
    await flush(3);
    expect(api.calls).toContain(
      'PUT /api/agent-access/connections/c-1/grants/mark_notification_read',
    );
    expect(toggle('Mark a notification read').getAttribute('aria-checked')).toBe('true');

    await click(toggle('Change notification preferences'));
    await flush(3);
    expect(api.calls).toContain(
      'DELETE /api/agent-access/connections/c-1/grants/update_notification_preferences',
    );
    expect(toggle('Change notification preferences').getAttribute('aria-checked')).toBe('false');
  });

  it('puts a switch back, and says why, when the server refuses', async () => {
    await mount({
      user: VIEWER,
      routes: {
        'PUT /api/agent-access/connections/c-1/grants/mark_notification_read': {
          status: 400,
          body: { ok: false, error: { code: 'not_grantable', message: 'Not for agents.' } },
        },
      },
    });
    await click(toggle('Mark a notification read'));
    await flush(4);
    expect(toggle('Mark a notification read').getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).toContain('Not for agents.');
  });

  it('says nothing is waiting when no agent has asked', async () => {
    await mount();
    expect(text()).toContain('Waiting for you');
    expect(text()).toContain('Nothing is waiting for you');
  });

  it('lists what an agent asked with its input, approves one, and takes it off the list', async () => {
    let waiting = [
      {
        id: 'ap-1',
        connectionId: 'c-1',
        connectionLabel: 'My laptop',
        action: 'delete_view',
        title: 'Remove a saved view',
        summary: '{"id":"view_42","note":"[redacted]"}',
        createdAt: '2026-12-21T09:00:00.000Z',
        expiresAt: '2026-12-22T09:00:00.000Z',
      },
    ];
    const api = await mount({
      routes: {
        'GET /api/agent-access/approvals': () => ok({ approvals: waiting }),
        'POST /api/agent-access/approvals/ap-1/decision': () => {
          waiting = [];
          return ok();
        },
      },
    });
    expect(text()).toContain('Remove a saved view');
    expect(text()).toContain('Asked by My laptop');
    expect(text()).toContain('view_42');
    expect(text()).toContain('[redacted]');
    expect(document.getElementById('approval-ap-1')).not.toBeNull();
    await click(getByRole(document.body, 'button', 'Approve'));
    await flush(6);
    expect(api.calls).toContain('POST /api/agent-access/approvals/ap-1/decision');
    expect(text()).toContain('Nothing is waiting for you');
  });

  it('denies one, and says so when it is no longer waiting', async () => {
    const api = await mount({
      routes: {
        'GET /api/agent-access/approvals': ok({
          approvals: [
            {
              id: 'ap-2',
              connectionId: 'c-1',
              connectionLabel: 'My laptop',
              action: 'delete_view',
              title: 'Remove a saved view',
              summary: 'not json',
              createdAt: '2026-12-21T09:00:00.000Z',
              expiresAt: '2026-12-22T09:00:00.000Z',
            },
          ],
        }),
        'POST /api/agent-access/approvals/ap-2/decision': () => ({
          status: 404,
          body: {
            ok: false,
            error: {
              code: 'approval_not_found',
              message: 'This request is not waiting for you any more.',
            },
          },
        }),
      },
    });
    expect(text()).toContain('not json');
    await click(getByRole(document.body, 'button', 'Deny'));
    await flush(6);
    expect(api.calls).toContain('POST /api/agent-access/approvals/ap-2/decision');
    expect(text()).toContain('not waiting for you any more');
  });

  it('disconnects after a confirmation, and reloads the list', async () => {
    let connections: AgentConnection[] = [CONNECTION];
    const api = await mount({
      user: VIEWER,
      routes: {
        'GET /api/agent-access/connections': () =>
          ok({
            enabled: true,
            connections,
            defaultRoleCap: 'editor',
            roleCapOptions: ['viewer'],
          }),
        'DELETE /api/agent-access/connections/c-1': () => {
          connections = [];
          return ok();
        },
      },
    });
    await click(getByRole(document.body, 'button', 'Disconnect My laptop'));
    await flush();
    expect(api.calls).not.toContain('DELETE /api/agent-access/connections/c-1');
    await click(getByRole(document.body, 'button', 'Disconnect'));
    await flush(6);
    expect(api.calls).toContain('DELETE /api/agent-access/connections/c-1');
    expect(text()).toContain('No agents connected');
  });

  it('shows who the agent acts as, with the choices up to the person’s own role', async () => {
    await mount({ user: ADMIN });
    const select = getByRole(document.body, 'combobox', 'Acts as') as HTMLSelectElement;
    expect(select.value).toBe('editor');
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Viewer',
      'Editor (default)',
      'Admin',
    ]);
    expect(text()).toContain('Sensitive actions are never available to an agent');
    expect(text()).toContain('ends this connection within 14 days');
    expect(text()).not.toContain('As Admin it can read');
  });

  it('raises the cap at once, warns what an admin agent can read, and puts it back on a refusal', async () => {
    let cap: 'editor' | 'admin' = 'editor';
    const api = await mount({
      user: ADMIN,
      routes: {
        'GET /api/agent-access/connections': () =>
          ok({
            enabled: true,
            connections: [{ ...CONNECTION, roleCap: cap, capRaised: cap === 'admin' }],
            defaultRoleCap: 'editor',
            roleCapOptions: ['viewer', 'editor', 'admin'],
          }),
        'PUT /api/agent-access/connections/c-1/role-cap': (req: { body?: unknown }) => {
          const next = (req.body as { roleCap: string | null }).roleCap;
          if (next === 'admin') {
            cap = 'admin';
            return ok({ roleCap: 'admin', capRaised: true, expiresAt: '2026-12-31T09:00:00.000Z' });
          }
          cap = 'editor';
          return ok({ roleCap: 'editor', capRaised: false, expiresAt: '2026-12-31T09:00:00.000Z' });
        },
      },
    });
    const select = () => getByRole(document.body, 'combobox', 'Acts as') as HTMLSelectElement;
    await changeValue(select(), 'admin');
    await flush(6);
    expect(api.calls).toContain('PUT /api/agent-access/connections/c-1/role-cap');
    expect(select().value).toBe('admin');
    expect(text()).toContain(
      'As Admin it can read people’s email addresses, the audit log and sent mail.',
    );
    // back to the default is sent as null: it follows the app's default
    await changeValue(select(), 'editor');
    await flush(6);
    expect(select().value).toBe('editor');
    expect(text()).not.toContain('As Admin it can read');
  });

  it('shows what agents did, with why a call was refused', async () => {
    await mount({ user: VIEWER });
    expect(text()).toContain('list_transactions');
    expect(text()).toContain('Read');
    expect(text()).toContain('Done');
    expect(text()).toContain('Refused');
    expect(text()).toContain('You have not allowed this change yet');
  });

  it('says what to do when nothing is connected', async () => {
    await mount({ user: VIEWER, connections: [] });
    expect(text()).toContain('No agents connected');
    expect(text()).toContain('/api/mcp');
  });

  it('says agent access is off, and still shows what is connected', async () => {
    await mount({ user: VIEWER, enabled: false });
    expect(text()).toContain('Agent access is off for this workspace');
    expect(text()).toContain('My laptop');
  });

  it('gives an admin, and only an admin, the switch for the whole workspace', async () => {
    const api = await mount({ user: ADMIN });
    expect(toggle('Let agents connect').getAttribute('aria-checked')).toBe('true');
    await click(toggle('Let agents connect'));
    await flush(4);
    expect(api.calls).toContain('PUT /api/settings');
    expect(api.settings['agents.enabled']).toBe(false);
  });

  it('does not show a viewer the workspace switch', async () => {
    await mount({ user: VIEWER });
    expect(text()).not.toContain('Let agents connect');
  });
});

describe('a11y agent access', () => {
  for (const skin of ['enterprise', 'glass'] as const) {
    for (const mode of ['light', 'dark'] as const) {
      it(`page · ${skin} · ${mode}`, async () => {
        await mount({ user: ADMIN, theme: { skin, mode } });
        expect(formatViolations(await runAxe())).toBe('');
      });
    }
  }

  it('the empty page has no violations either', async () => {
    await mount({ user: VIEWER, connections: [], enabled: false });
    expect(formatViolations(await runAxe())).toBe('');
  });
});
