import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '~/core/auth';
import { leaveApp } from '~/core/router';
import { formatViolations, runAxe } from '~/test/axe';
import { changeValue, click, getByRole } from '~/test/dom';
import { ADMIN, mockApi } from '~/test/mockApi';
import { flush, type Rendered, render } from '~/test/render';
import ConnectAgentPage from './ConnectAgentPage';

vi.mock('~/core/router', async (original) => ({
  ...(await original<typeof import('~/core/router')>()),
  leaveApp: vi.fn<(url: string) => void>(),
}));

let view: Rendered | null = null;
beforeEach(() => {
  window.history.replaceState(null, '', '/connect/agent?req=r-1');
  vi.mocked(leaveApp).mockClear();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  window.history.replaceState(null, '', '/');
});

const REQUEST = {
  requestId: 'r-1',
  clientName: 'Claude Code',
  clientHost: 'agent.example',
  redirectHost: '127.0.0.1:53682',
  loopback: true,
  defaultLabel: 'Claude Code',
  expiresAt: '2026-12-16T10:10:00.000Z',
};
const ok = (body: Record<string, unknown> = {}) => ({ body: { ok: true, ...body } });
const fail = (status: number, code: string, message: string) => ({
  status,
  body: { ok: false, error: { code, message } },
});

type Routes = NonNullable<Parameters<typeof mockApi>[0]>['routes'];
async function mount(routes: Routes = {}, theme: Parameters<typeof render>[1] = {}) {
  const api = mockApi({
    routes: { 'GET /api/agent-access/requests/r-1': ok({ request: REQUEST }), ...routes },
  });
  view = await render(
    <AuthProvider>
      <ConnectAgentPage />
    </AuthProvider>,
    theme,
  );
  await flush(6);
  return api;
}
const text = () => document.body.textContent ?? '';

describe('ConnectAgentPage', () => {
  it('shows who asks, where from and back to, who you are, and that it starts read-only', async () => {
    await mount();
    expect(document.querySelector('h1')?.textContent).toBe('Connect an agent');
    expect(text()).toContain('Allow Claude Code to use this workspace as you?');
    // any client can call itself "Claude Code": its address and the redirect host are shown too
    expect(text()).toContain('agent.example');
    expect(text()).toContain('127.0.0.1:53682');
    expect(text()).toContain('Runs on this computer');
    expect(text()).toContain(`${ADMIN.name} (${ADMIN.email})`);
    expect(text()).toContain('Read-only. You can allow changes per action later in Agent access.');
  });

  it('does not say "this computer" for a remote callback', async () => {
    await mount({
      'GET /api/agent-access/requests/r-1': ok({
        request: { ...REQUEST, loopback: false, redirectHost: 'agent.example' },
      }),
    });
    expect(text()).not.toContain('Runs on this computer');
  });

  it('approves, with the chosen name, and sends the browser to the address the server gives', async () => {
    let sent: unknown;
    await mount({
      'POST /api/agent-access/requests/r-1/approve': (req) => {
        sent = req.body;
        return ok({ redirectTo: 'http://127.0.0.1:53682/callback?code=abc&state=s' });
      },
    });
    await changeValue(getByRole(document.body, 'textbox', 'Name this connection'), 'My laptop');
    await click(getByRole(document.body, 'button', 'Approve'));
    await flush(4);
    expect(sent).toEqual({ label: 'My laptop' });
    expect(leaveApp).toHaveBeenCalledWith('http://127.0.0.1:53682/callback?code=abc&state=s');
  });

  it('denies, and goes back to the agent with the refusal', async () => {
    let denied = false;
    await mount({
      'POST /api/agent-access/requests/r-1/deny': () => {
        denied = true;
        return ok({ redirectTo: 'http://127.0.0.1:53682/callback?error=access_denied' });
      },
    });
    await click(getByRole(document.body, 'button', 'Deny'));
    await flush(4);
    expect(denied).toBe(true);
    expect(leaveApp).toHaveBeenCalledWith('http://127.0.0.1:53682/callback?error=access_denied');
    // the page says what was sent: Denied, never Approved
    const labels = [...document.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(labels).toContain('Denied');
    expect(labels).not.toContain('Approved');
  });

  it('says a request that is unknown, used, expired or someone else’s has ended', async () => {
    await mount({
      'GET /api/agent-access/requests/r-1': fail(404, 'request_not_found', 'Not found.'),
    });
    expect(text()).toContain('This request has ended');
    expect(document.querySelector('button')?.textContent).not.toBe('Approve');
  });

  it('says agent access is off, when it is', async () => {
    await mount({
      'GET /api/agent-access/requests/r-1': fail(503, 'agents_disabled', 'Off.'),
    });
    expect(text()).toContain('Agent access is off');
  });

  it('says so when the link has no request in it', async () => {
    window.history.replaceState(null, '', '/connect/agent');
    await mount();
    expect(text()).toContain('This request has ended');
  });

  it('keeps the buttons and shows the reason when approving fails', async () => {
    await mount({
      'POST /api/agent-access/requests/r-1/approve': fail(500, 'internal_error', 'Try later.'),
    });
    await click(getByRole(document.body, 'button', 'Approve'));
    await flush(4);
    expect(text()).toContain('Try later.');
    expect(leaveApp).not.toHaveBeenCalled();
    expect(getByRole(document.body, 'button', 'Approve').hasAttribute('disabled')).toBe(false);
  });
});

describe('a11y connect agent', () => {
  for (const skin of ['enterprise', 'glass'] as const) {
    for (const mode of ['light', 'dark'] as const) {
      it(`request · ${skin} · ${mode}`, async () => {
        await mount({}, { skin, mode });
        expect(formatViolations(await runAxe())).toBe('');
      });
    }
  }

  it('the ended request has no violations either', async () => {
    await mount({
      'GET /api/agent-access/requests/r-1': fail(404, 'request_not_found', 'Not found.'),
    });
    expect(formatViolations(await runAxe())).toBe('');
  });
});
