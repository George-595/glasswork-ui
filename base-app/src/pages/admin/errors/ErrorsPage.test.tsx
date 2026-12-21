import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ErrorDetail, ErrorGroup, ErrorStatus } from '~/core/api';
import { Toaster } from '~/core/ui';
import { formatViolations, runAxe } from '~/test/axe';
import { accessibleName, click, getAllByRole, getByRole } from '~/test/dom';
import { mockApi } from '~/test/mockApi';
import { flush, type Rendered, render } from '~/test/render';
import ErrorsPage from './ErrorsPage';

const FP_A = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const FP_B = '0f1e2d3c4b5a69788796a5b4c3d2e1f0';
const FP_C = 'c0ffee00c0ffee00c0ffee00c0ffee00';

const GROUP = (fingerprint: string, over: Partial<ErrorGroup> = {}): ErrorGroup => ({
  fingerprint,
  fingerprintVersion: 1,
  source: 'http',
  location: 'GET /api/orders/:id',
  errorType: 'TypeError',
  frames: ['getOrder@server/orders.ts', 'run@server/router.ts'],
  status: 'open',
  count: 7,
  firstSeenAt: '2026-12-20T08:00:00.000Z',
  lastSeenAt: '2026-12-20T09:30:00.000Z',
  firstRelease: '0123456789abcdef0123456789abcdef01234567',
  lastRelease: '89abcdef0123456789abcdef0123456789abcdef',
  lastTraceId: 'f'.repeat(32),
  lastSpanId: 'e'.repeat(16),
  lastRequestId: 'req-abc12345',
  lastAlertAt: '2026-12-20T08:00:30.000Z',
  ...over,
});

const GROUPS = [
  GROUP(FP_A),
  GROUP(FP_B, { location: 'job send_email', source: 'job', errorType: 'RangeError', count: 2 }),
  GROUP(FP_C, { status: 'resolved', location: 'page /report', source: 'ssr', count: 1 }),
];

const detailOf = (g: ErrorGroup): ErrorDetail => ({
  ...g,
  sample: [
    {
      traceId: 't',
      spanId: 's1',
      parentSpanId: null,
      name: 'GET /api/orders/:id',
      kind: 'server',
      startTime: 0,
      endTime: 41.4,
      status: 'error',
      attributes: {},
    },
    {
      traceId: 't',
      spanId: 's2',
      parentSpanId: 's1',
      name: 'SELECT orders',
      kind: 'client',
      startTime: 2,
      endTime: 9,
      status: 'ok',
      attributes: {},
    },
  ],
  alerts: [
    {
      reason: 'new',
      status: 'pending',
      createdAt: '2026-12-20T08:00:00.000Z',
      dueAt: '2026-12-20T08:05:00.000Z',
      finishedAt: null,
      release: null,
    },
    {
      reason: 'rising',
      status: 'in_app',
      createdAt: '2026-12-20T09:00:00.000Z',
      dueAt: '2026-12-20T09:00:30.000Z',
      finishedAt: '2026-12-20T09:00:31.000Z',
      release: '89abcdef0123456789abcdef0123456789abcdef',
    },
  ],
});

/* A stateful fake of the three actions: the list filters by status, `from` is checked. */
function errors(opts: { staleOnce?: boolean } = {}) {
  let list = [...GROUPS];
  let stale = opts.staleOnce === true;
  const api = mockApi({
    routes: {
      'GET /api/admin/errors': (req) => {
        const status = req.query.get('status');
        return {
          body: { ok: true, groups: status ? list.filter((g) => g.status === status) : list },
        };
      },
      ...Object.fromEntries(
        GROUPS.map((g) => [
          `GET /api/admin/errors/${g.fingerprint}`,
          () => {
            const now = list.find((x) => x.fingerprint === g.fingerprint) as ErrorGroup;
            return { body: { ok: true, ...detailOf(now) } };
          },
        ]),
      ),
      ...Object.fromEntries(
        GROUPS.map((g) => [
          `POST /api/admin/errors/${g.fingerprint}/status`,
          (req: { body: unknown }) => {
            const { from, to } = req.body as { from: ErrorStatus; to: ErrorStatus };
            const now = list.find((x) => x.fingerprint === g.fingerprint) as ErrorGroup;
            if (stale) {
              // someone else muted it between the list and the click
              stale = false;
              list = list.map((x) => (x === now ? { ...x, status: 'muted' as const } : x));
              return { body: { ok: true, changed: false } };
            }
            if (now.status !== from) return { body: { ok: true, changed: false } };
            list = list.map((x) => (x === now ? { ...x, status: to } : x));
            return { body: { ok: true, changed: true } };
          },
        ]),
      ),
    },
  });
  return api;
}

let view: Rendered | null = null;
beforeEach(() => {
  window.history.replaceState(null, '', '/admin/errors');
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  window.history.replaceState(null, '', '/');
});

async function renderPage(opts: Parameters<typeof render>[1] = {}) {
  view = await render(
    <main>
      <ErrorsPage />
      <Toaster />
    </main>,
    opts,
  );
  await flush();
}

const rows = () => getAllByRole(document.body, 'row').slice(1);
const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement | null;
const calls = (api: ReturnType<typeof errors>) => api.fetch.mock.calls.map((c) => String(c[0]));

describe('ErrorsPage list', () => {
  it('lists the open groups: where, type, count, last seen, release and a status in words', async () => {
    errors();
    await renderPage();
    const text = rows().map((r) => r.textContent ?? '');
    expect(text).toHaveLength(2);
    expect(text[0]).toContain('GET /api/orders/:id');
    expect(text[0]).toContain('TypeError');
    expect(text[0]).toContain('7');
    expect(text[0]).toContain('20 Dec 2026, 09:30');
    expect(text[0]).toContain('89abcde');
    expect(text[0]).toContain('Open');
    expect(text[1]).toContain('job send_email');
  });

  it('draws a status icon beside the word, hidden from the accessible name', async () => {
    errors();
    await renderPage();
    const badge = rows()[0]?.querySelector('.ui-badge, [class*="badge"]');
    expect(badge?.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(badge?.textContent).toContain('Open');
  });

  it('filters through the server: Resolved, then Muted (empty)', async () => {
    const api = errors();
    await renderPage();
    await click(getByRole(document.body, 'radio', 'Resolved'));
    await flush();
    expect(calls(api).some((u) => u.includes('status=resolved'))).toBe(true);
    expect(rows().map((r) => r.textContent)).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('page /report');
    expect(rows()[0]?.textContent).toContain('Resolved');
    await click(getByRole(document.body, 'radio', 'Muted'));
    await flush();
    expect(document.body.textContent).toContain('No muted errors');
  });

  it('shows an empty state for no open errors', async () => {
    mockApi({ routes: { 'GET /api/admin/errors': { body: { ok: true, groups: [] } } } });
    await renderPage();
    expect(document.body.textContent).toContain('No open errors');
  });

  it('says so when the errors cannot be read', async () => {
    mockApi({
      routes: {
        'GET /api/admin/errors': {
          status: 500,
          body: { ok: false, error: { code: 'internal_error', message: 'Boom' } },
        },
      },
    });
    await renderPage();
    expect(getAllByRole(document.body, 'alert').length).toBeGreaterThan(0);
  });
});

describe('ErrorsPage sheet', () => {
  it('opens a group from its row: frames, releases, alert history, spans', async () => {
    errors();
    await renderPage();
    await click(getAllByRole(rows()[0] as HTMLElement, 'button')[0] as HTMLElement);
    await flush();
    const s = sheet() as HTMLElement;
    expect(s.textContent).toContain('GET /api/orders/:id');
    expect(s.textContent).toContain('getOrder@server/orders.ts');
    expect(s.textContent).toContain('0123456'); // first release
    expect(s.textContent).toContain('89abcde'); // last release
    expect(s.textContent).toContain(FP_A);
    expect(window.location.hash).toBe(`#${FP_A}`);
  });

  it('says each alert status in words', async () => {
    errors();
    window.location.hash = `#${FP_A}`;
    await renderPage();
    const text = sheet()?.textContent ?? '';
    expect(text).toContain('waiting until 20 Dec 2026, 08:05');
    expect(text).toContain('in-app only');
    expect(text).toContain('New error');
    expect(text).toContain('Rising');
  });

  it('draws the spans as a tree with each name, duration and an error in text', async () => {
    errors();
    window.location.hash = `#${FP_A}`;
    await renderPage();
    const tree = getByRole(sheet() as HTMLElement, 'tree', 'Spans of the latest failure');
    const items = getAllByRole(tree, 'treeitem');
    expect(items).toHaveLength(2);
    expect(accessibleName(items[0] as HTMLElement)).toContain('GET /api/orders/:id');
    expect(items[0]?.textContent).toContain('error · 41 ms');
    expect(items[1]?.textContent).toContain('SELECT orders');
    expect(items[1]?.textContent).toContain('7 ms');
    expect(items[1]?.textContent).not.toContain('error');
  });

  it('opens the sheet from a full-fingerprint hash, even for a group not in the filter', async () => {
    errors();
    window.location.hash = `#${FP_C}`; // resolved; the list shows Open
    await renderPage();
    expect(sheet()?.textContent).toContain('page /report');
    expect(sheet()?.textContent).toContain('Resolved');
  });

  it('opens nothing for an 8-hex hash, a 31-hex hash or another fragment', async () => {
    const api = errors();
    for (const hash of [`#${FP_A.slice(0, 8)}`, `#${FP_A.slice(1)}`, '#main']) {
      window.location.hash = hash;
      await renderPage();
      expect(sheet()).toBeNull();
      await view?.unmount();
    }
    expect(calls(api).some((u) => u.includes('/api/admin/errors/'))).toBe(false);
  });

  it('shows the not-found state for a well-formed fingerprint that does not exist', async () => {
    mockApi({
      routes: {
        'GET /api/admin/errors': { body: { ok: true, groups: [] } },
        [`GET /api/admin/errors/${'9'.repeat(32)}`]: {
          status: 404,
          body: { ok: false, error: { code: 'error_not_found', message: 'No such error group.' } },
        },
      },
    });
    window.location.hash = `#${'9'.repeat(32)}`;
    await renderPage();
    expect(sheet()?.textContent).toContain('No such error group');
  });

  it('closes by taking the fragment off the address', async () => {
    errors();
    window.location.hash = `#${FP_A}`;
    await renderPage();
    await click(getByRole(sheet() as HTMLElement, 'button', 'Close'));
    await flush();
    expect(window.location.hash).toBe('');
    expect(sheet()).toBeNull();
  });
});

describe('ErrorsPage status changes', () => {
  it('Resolve sends from and to, then shows Resolved and refreshes the list', async () => {
    const api = errors();
    window.location.hash = `#${FP_A}`;
    await renderPage();
    expect(
      getAllByRole(sheet() as HTMLElement, 'button')
        .map((b) => b.textContent)
        .filter((t) => ['Resolve', 'Mute', 'Reopen'].includes(t ?? '')),
    ).toEqual(['Resolve', 'Mute']);
    await click(getByRole(sheet() as HTMLElement, 'button', 'Resolve'));
    await flush();
    expect(api.calls).toContain(`POST /api/admin/errors/${FP_A}/status`);
    const post = api.fetch.mock.calls.find((c) => String(c[0]).endsWith('/status'));
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ from: 'open', to: 'resolved' });
    expect(sheet()?.textContent).toContain('Resolved');
    expect(getByRole(sheet() as HTMLElement, 'button', 'Reopen')).toBeTruthy();
    expect(sheet()?.textContent).not.toContain('Someone changed this first.');
    // the open list lost the group
    expect(rows().map((r) => r.textContent)).toHaveLength(1);
  });

  it('says "Someone changed this first." when from is stale, and shows the real status', async () => {
    errors({ staleOnce: true });
    window.location.hash = `#${FP_A}`;
    await renderPage();
    await click(getByRole(sheet() as HTMLElement, 'button', 'Resolve'));
    await flush();
    expect(sheet()?.textContent).toContain('Someone changed this first.');
    expect(sheet()?.textContent).toContain('Muted');
    expect(
      getAllByRole(sheet() as HTMLElement, 'button').some((b) => b.textContent === 'Resolve'),
    ).toBe(false);
  });

  it('Reopen takes a resolved group back to open', async () => {
    errors();
    window.location.hash = `#${FP_C}`;
    await renderPage();
    await click(getByRole(sheet() as HTMLElement, 'button', 'Reopen'));
    await flush();
    expect(sheet()?.textContent).toContain('Open');
    expect(getByRole(sheet() as HTMLElement, 'button', 'Resolve')).toBeTruthy();
  });

  it('has exactly one primary button in the drawer', async () => {
    errors();
    window.location.hash = `#${FP_A}`;
    await renderPage();
    const primary = Array.from((sheet() as HTMLElement).querySelectorAll('button')).filter(
      (b) => b.getAttribute('data-variant') === 'primary',
    );
    expect(primary.map((b) => b.textContent)).toEqual(['Resolve']);
  });
});

describe('a11y errors', () => {
  for (const skin of ['enterprise', 'glass'] as const) {
    for (const mode of ['light', 'dark'] as const) {
      it(`list · ${skin} · ${mode}`, async () => {
        errors();
        await renderPage({ skin, mode });
        expect(formatViolations(await runAxe())).toBe('');
      });

      it(`open group · ${skin} · ${mode}`, async () => {
        errors();
        window.location.hash = `#${FP_A}`;
        await renderPage({ skin, mode });
        expect(formatViolations(await runAxe())).toBe('');
      });
    }
  }
});
