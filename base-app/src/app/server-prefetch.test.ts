import { describe, expect, it } from 'vitest';
import { ROUTES } from './routes';
import { SERVER_PREFETCH } from './server-prefetch';

describe('server prefetch (server rendering)', () => {
  const prefetch = (id: string, url: string) =>
    SERVER_PREFETCH[id]?.(new URL(url, 'http://app.test'));

  it('Home asks for the five calls its first render makes, at the default range', () => {
    expect(prefetch('home', '/')).toEqual([
      '/metrics/kpis?days=30',
      '/metrics/revenue?days=30&compare=true',
      '/metrics/categories',
      '/transactions',
      '/activity',
    ]);
  });

  it('Table asks for exactly the page its address names', () => {
    expect(prefetch('table', '/table')).toEqual(['/transactions?page=1&pageSize=25&sort=-date']);
    expect(prefetch('table', '/table?page=2&size=10&status=paid,failed&sort=-amount&q=ab')).toEqual(
      ['/transactions?page=2&pageSize=10&sort=-amount&q=ab&status=paid&status=failed'],
    );
    expect(prefetch('table', '/table?mode=browser')).toEqual(['/transactions']);
  });

  it('a page that declares nothing is rendered with its loading state', () => {
    expect(SERVER_PREFETCH.graphs).toBeUndefined();
  });

  it('every entry names a route', () => {
    for (const id of Object.keys(SERVER_PREFETCH))
      expect(ROUTES.some((r) => r.id === id)).toBe(true);
  });
});
