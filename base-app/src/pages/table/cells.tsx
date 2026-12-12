import type { Transaction } from '~/core/api';
import { Badge, Cluster, Eyebrow, Money, Stack } from '~/core/ui';
import { STATUS_BADGE, STATUS_LABEL, sumMinor } from './vocab';

/* The transactions table's cells that are more than text. */

export function AmountCell({ t }: { t: Transaction }) {
  return <Money minor={t.amountMinor} />;
}

export function AmountFooter({ rows, label }: { rows: readonly Transaction[]; label: string }) {
  return (
    // label over the figure, so the total does not make the Amount column twice its rows' width
    <Stack gap={0} align="end">
      <Eyebrow as="span">{label}</Eyebrow>
      <Money minor={sumMinor(rows)} />
    </Stack>
  );
}

export function StatusCell({ t, reviewed }: { t: Transaction; reviewed: boolean }) {
  return (
    <Cluster gap={1}>
      <Badge variant={STATUS_BADGE[t.status]}>{STATUS_LABEL[t.status]}</Badge>
      {reviewed && (
        <Badge variant="info" title="Demo only: marked in this tab, nothing is saved">
          Reviewed (demo)
        </Badge>
      )}
    </Cluster>
  );
}
