import type { ValueFormat } from '~/core/api';
import { formatMoney, formatNumber, formatPercent } from '~/core/utils';

/* How an assistant figure is shown: `gbp` values are pounds (formatMoney takes pence, hence the
   x100), `percent` is a ratio, anything else a plain number. */
export function formatValue(format: ValueFormat | undefined, compact = false) {
  if (format === 'gbp') return (n: number) => formatMoney(Math.round(n * 100), 'GBP', { compact });
  if (format === 'percent') return (n: number) => formatPercent(n);
  return (n: number) => formatNumber(n, compact ? { compact: true } : undefined);
}
