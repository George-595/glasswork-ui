import type { ComponentType } from 'react';
import { lazyResolved } from '~/core/lazy';

/* The home page's panels, each a lazy handle over the one shared HomeSections file (see
   HomePage.tsx for why they are split off). */
const loadSections = () => import('./HomeSections');
const part = <P extends object>(
  pick: (m: Awaited<ReturnType<typeof loadSections>>) => ComponentType<P>,
) => lazyResolved<P>(() => loadSections().then((m) => ({ default: pick(m) })));
export const kpis = part((m) => m.KpiSection);
export const revenue = part((m) => m.RevenuePanel);
export const spend = part((m) => m.SpendPanel);
export const insights = part((m) => m.TransactionInsights);
export const activity = part((m) => m.ActivityPanel);
// start fetching the figures now, in step with the page, not when the first panel asks
void loadSections();

/** Settles when every panel's file has arrived. A server render awaits it before rendering and the
    browser before it hydrates (routes.ts `PageModule`), so the panels are drawn in place. */
export const ready = () =>
  Promise.all([kpis, revenue, spend, insights, activity].map((p) => p.load()));
