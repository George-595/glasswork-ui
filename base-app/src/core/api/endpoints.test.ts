import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, apiPaths } from './endpoints';
import { ACTION_ROUTES } from './routes.gen';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch() {
  const spy = vi.fn<(url: string) => Promise<Response>>(
    async () => new Response('{"ok":true}', { status: 200 }),
  );
  vi.stubGlobal('fetch', spy);
  return spy;
}

describe('apiPaths (built from the action route table)', () => {
  it('names page, which is what switches the server to table mode', () => {
    expect(apiPaths.transactionsPage({})).toBe('/transactions?page=1');
  });

  it('writes sort, search and facets as repeated keys', () => {
    const url = new URL(
      apiPaths.transactionsPage({
        page: 3,
        pageSize: 50,
        sort: ['-date', 'customer'],
        q: 'acme & co',
        status: ['paid', 'failed'],
        category: ['Travel'],
        from: '2026-10-01T00:00:00.000Z',
        before: '2026-10-08T00:00:00.000Z',
      }),
      'http://x.test',
    );
    expect(url.pathname).toBe('/transactions');
    expect([...url.searchParams]).toEqual([
      ['page', '3'],
      ['pageSize', '50'],
      ['sort', '-date'],
      ['sort', 'customer'],
      ['q', 'acme & co'],
      ['status', 'paid'],
      ['status', 'failed'],
      ['category', 'Travel'],
      ['from', '2026-10-01T00:00:00.000Z'],
      ['before', '2026-10-08T00:00:00.000Z'],
    ]);
  });

  it('leaves empty filters out', () => {
    expect(apiPaths.transactionsPage({ q: '', status: [], category: [], sort: [] })).toBe(
      '/transactions?page=1',
    );
  });

  it('is the action routes with /api taken off, one for each GET', () => {
    expect(apiPaths.settings).toBe('/settings');
    expect(apiPaths.transactions).toBe('/transactions');
    expect(apiPaths.activity).toBe('/activity');
    expect(apiPaths.categories).toBe('/metrics/categories');
    expect(apiPaths.kpis()).toBe('/metrics/kpis');
    expect(apiPaths.kpis(30)).toBe('/metrics/kpis?days=30');
    expect(apiPaths.revenue()).toBe('/metrics/revenue?days=90');
    expect(apiPaths.revenue(30, true)).toBe('/metrics/revenue?days=30&compare=true');
    for (const name of [
      'get_settings',
      'list_transactions',
      'get_activity',
      'get_category_totals',
      'get_kpis',
      'get_revenue',
    ] as const) {
      expect(ACTION_ROUTES[name].method).toBe('GET');
    }
  });
});

describe('transaction endpoints', () => {
  it('transactionsPage calls the list route with the query', async () => {
    const spy = stubFetch();
    await api.transactionsPage({ page: 2, sort: ['-amount'] });
    expect(spy.mock.calls[0]?.[0]).toBe('/api/transactions?page=2&sort=-amount');
  });

  it('transaction encodes the id into the path', async () => {
    const spy = stubFetch();
    await api.transaction('tx 1/2');
    expect(spy.mock.calls[0]?.[0]).toBe('/api/transactions/tx%201%2F2');
  });
});

describe('user management endpoints', () => {
  it('updateUser PATCHes the user with only the fields given', async () => {
    const spy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response('{"ok":true}', { status: 200 }),
    );
    vi.stubGlobal('fetch', spy);
    await api.updateUser('usr 1', { role: 'editor' });
    expect(spy.mock.calls[0]?.[0]).toBe('/api/users/usr%201');
    expect(spy.mock.calls[0]?.[1]?.method).toBe('PATCH');
    expect(spy.mock.calls[0]?.[1]?.body).toBe('{"role":"editor"}');
  });

  it('resendInvite POSTs to the user’s resend-invite route', async () => {
    const spy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response('{"ok":true}', { status: 200 }),
    );
    vi.stubGlobal('fetch', spy);
    await api.resendInvite('usr_1');
    expect(spy.mock.calls[0]?.[0]).toBe('/api/users/usr_1/resend-invite');
    expect(spy.mock.calls[0]?.[1]?.method).toBe('POST');
  });
});

describe('platform endpoints', () => {
  function spyFetch() {
    const spy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response('{"ok":true}', { status: 200 }),
    );
    vi.stubGlobal('fetch', spy);
    return spy;
  }

  it('settings GETs, updateSettings PUTs only what it is given', async () => {
    const spy = spyFetch();
    await api.settings();
    await api.updateSettings({ 'workspace.name': 'Acme HQ' });
    expect(spy.mock.calls[0]?.[0]).toBe('/api/settings');
    expect(spy.mock.calls[1]?.[0]).toBe('/api/settings');
    expect(spy.mock.calls[1]?.[1]?.method).toBe('PUT');
    expect(spy.mock.calls[1]?.[1]?.body).toBe('{"workspace.name":"Acme HQ"}');
  });

  it('emails and email name the page and the encoded id', async () => {
    const spy = spyFetch();
    await api.emails();
    await api.emails(3, 50);
    await api.email('em 1/2');
    expect(spy.mock.calls.map((c) => c[0])).toEqual([
      '/api/admin/emails?page=1&pageSize=25',
      '/api/admin/emails?page=3&pageSize=50',
      '/api/admin/emails/em%201%2F2',
    ]);
  });

  it('jobs names the status only when given, and retryJob POSTs', async () => {
    const spy = spyFetch();
    await api.jobs();
    await api.jobs({ status: 'dead', page: 2, pageSize: 10 });
    await api.retryJob('job 1');
    expect(spy.mock.calls.map((c) => c[0])).toEqual([
      '/api/admin/jobs?page=1&pageSize=25',
      '/api/admin/jobs?status=dead&page=2&pageSize=10',
      '/api/admin/jobs/job%201/retry',
    ]);
    expect(spy.mock.calls[2]?.[1]?.method).toBe('POST');
  });

  it('errors, errorGroup and setErrorStatus use the error routes', async () => {
    const spy = spyFetch();
    const fp = 'a'.repeat(32);
    await api.errors();
    await api.errors({ status: 'resolved', limit: 100 });
    await api.errorGroup(fp);
    await api.setErrorStatus(fp, 'open', 'resolved');
    expect(spy.mock.calls.map((c) => c[0])).toEqual([
      '/api/admin/errors',
      '/api/admin/errors?status=resolved&limit=100',
      `/api/admin/errors/${fp}`,
      `/api/admin/errors/${fp}/status`,
    ]);
    expect(spy.mock.calls[3]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(spy.mock.calls[3]?.[1]?.body))).toEqual({
      from: 'open',
      to: 'resolved',
    });
  });
});

describe('every action call goes out on its route', () => {
  function spyFetch() {
    const spy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response('{"ok":true}', { status: 200 }),
    );
    vi.stubGlobal('fetch', spy);
    return spy;
  }

  it('sends the method, path and body the old hand-written calls did', async () => {
    const spy = spyFetch();
    await api.account();
    await api.updateAccount({ name: 'Ada' });
    await api.changePassword({ currentPassword: 'a', newPassword: 'b' });
    await api.revokeSession('s 1');
    await api.revokeOtherSessions();
    await api.removeAvatar();
    await api.kpis(7);
    await api.notifications({ cursor: 'c1', unreadOnly: true, limit: 5 });
    await api.markNotificationRead('n/1');
    await api.markAllNotificationsRead();
    await api.saveNotificationPreferences({
      preferences: [{ kind: 'team', inApp: true, email: false }],
    });
    await api.inviteUser({ name: 'A', email: 'a@b.test', role: 'viewer', sendWelcome: false });
    await api.approveAgentRequest('r1', { label: 'Mine' });
    await api.denyAgentRequest('r1');
    await api.revokeAgentConnection('c 1');
    await api.grantAgentWrite('c1', 'save_view');
    await api.revokeAgentWrite('c1', 'save_view');
    await api.renameConversation('k1', 'New');
    await api.deleteConversation('k1');
    const calls = spy.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url, init?.body]);
    expect(calls).toEqual([
      ['GET', '/api/account', undefined],
      ['PATCH', '/api/account', '{"name":"Ada"}'],
      ['POST', '/api/account/password', '{"currentPassword":"a","newPassword":"b"}'],
      ['DELETE', '/api/account/sessions/s%201', undefined],
      ['POST', '/api/account/sessions/revoke-others', '{}'],
      ['DELETE', '/api/account/avatar', undefined],
      ['GET', '/api/metrics/kpis?days=7', undefined],
      ['GET', '/api/notifications?cursor=c1&unread=true&limit=5', undefined],
      ['POST', '/api/notifications/n%2F1/read', '{}'],
      ['POST', '/api/notifications/read-all', '{}'],
      [
        'PUT',
        '/api/notifications/preferences',
        '{"preferences":[{"kind":"team","inApp":true,"email":false}]}',
      ],
      ['POST', '/api/users', '{"name":"A","email":"a@b.test","role":"viewer","sendWelcome":false}'],
      ['POST', '/api/agent-access/requests/r1/approve', '{"label":"Mine"}'],
      ['POST', '/api/agent-access/requests/r1/deny', '{}'],
      ['DELETE', '/api/agent-access/connections/c%201', undefined],
      ['PUT', '/api/agent-access/connections/c1/grants/save_view', '{}'],
      ['DELETE', '/api/agent-access/connections/c1/grants/save_view', undefined],
      ['PATCH', '/api/agent/conversations/k1', '{"title":"New"}'],
      ['DELETE', '/api/agent/conversations/k1', undefined],
    ]);
  });

  it('uploadAvatar PUTs the file itself as the body', async () => {
    const spy = spyFetch();
    const file = new File(['png'], 'a.png', { type: 'image/png' });
    await api.uploadAvatar(file);
    expect(spy.mock.calls[0]?.[0]).toBe('/api/account/avatar');
    expect(spy.mock.calls[0]?.[1]?.method).toBe('PUT');
    expect(spy.mock.calls[0]?.[1]?.body).toBe(file);
  });

  it('the generic door and the non-action calls keep their own paths', async () => {
    const spy = spyFetch();
    await api.me();
    await api.runAction('save view', { a: 1 });
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['/api/auth/me', '/api/actions/save%20view']);
  });
});
