import type { Category, Transaction, TransactionStatus } from '~/core/api';
import type { BadgeVariant } from '~/core/ui';
import { TRANSACTION_CATEGORIES, TRANSACTION_STATUSES } from '~/core/utils';

/* The transactions table's vocabulary: status words and tones, and the type guards for the
   URL's facet values. */

export const STATUS_LABEL: Record<TransactionStatus, string> = {
  paid: 'Paid',
  pending: 'Pending',
  failed: 'Failed',
  refunded: 'Refunded',
};
export const STATUS_BADGE: Record<TransactionStatus, BadgeVariant> = {
  paid: 'up',
  pending: 'warning',
  failed: 'down',
  refunded: 'neutral',
};

export const isStatus = (v: string): v is TransactionStatus =>
  (TRANSACTION_STATUSES as readonly string[]).includes(v);
export const isCategory = (v: string): v is Category =>
  (TRANSACTION_CATEGORIES as readonly string[]).includes(v);

export const sumMinor = (rows: readonly Transaction[]): number =>
  rows.reduce((sum, t) => sum + t.amountMinor, 0);
