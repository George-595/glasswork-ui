import { KpiRow } from '@glassyard/ui';
import { api, apiPaths, fromServer, type Kpi, type KpisResponse, useApiQuery } from '~/core/api';
import { formatMoney, formatNumber, formatPercent } from '~/core/utils';

function kpiFormat(unit: Kpi['unit']): (n: number) => string {
  if (unit === 'money') return (n) => formatMoney(Math.round(n));
  if (unit === 'percent') return (n) => formatPercent(n);
  return (n) => formatNumber(Math.round(n));
}

/** The key figures over the last `days`, each against the period before. */
export function KpiSection({ days }: { days: 7 | 30 | 90 }) {
  const q = useApiQuery(
    () => api.kpis(days).then((r) => r.kpis),
    days,
    fromServer(apiPaths.kpis(days), (r: KpisResponse) => r.kpis),
  );
  const items =
    q.status === 'success'
      ? q.data.map((k) => ({
          id: k.id,
          label: k.label,
          value: k.value,
          format: kpiFormat(k.unit),
          previous: k.previous,
          trend: k.trend,
          footnote: `vs previous ${days} days`,
        }))
      : [];
  return (
    <KpiRow
      label="key figures"
      items={items}
      loading={q.status === 'loading'}
      skeletonShape={{ foot: true, trend: true, footnote: true }}
      error={
        q.status === 'error' ? { what: 'key figures', error: q.error, onRetry: q.reload } : null
      }
    />
  );
}
