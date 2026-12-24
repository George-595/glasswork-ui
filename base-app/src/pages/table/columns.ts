import { createElement } from 'react';
import type { Transaction, TransactionFacets } from '~/core/api';
import type { Column } from '~/core/ui';
import { formatDate, TRANSACTION_CATEGORIES, TRANSACTION_STATUSES } from '~/core/utils';
import { AmountCell, AmountFooter, StatusCell } from './cells';
import { isStatus, STATUS_LABEL } from './vocab';

/* The transactions table's column definitions. The column keys are the API's sort keys
   ('amount', not 'amountMinor'), so a sort in the table state is a `sort=` value as it stands,
   in both modes. Plain data (cells come from cells.tsx), so this file holds no components. */

export interface ColumnOptions {
  /** Ids marked as reviewed in this tab (a demo; nothing is saved). */
  reviewed: ReadonlySet<string>;
  /** Server mode: the facet counts the API sent. Browser mode: undefined (the table counts). */
  facets: TransactionFacets | undefined;
  /** Labels the Amount footer honestly: the page's rows, or every filtered row. */
  totalLabel: string;
}

export function buildColumns({
  reviewed,
  facets,
  totalLabel,
}: ColumnOptions): Column<Transaction>[] {
  return [
    { key: 'customer', header: 'Customer', sortable: true, searchable: true },
    {
      key: 'description',
      header: 'Description',
      sortable: true,
      searchable: true,
      hideable: true,
    },
    {
      key: 'category',
      header: 'Category',
      sortable: true,
      hideable: true,
      facet: true,
      facetOptions: TRANSACTION_CATEGORIES.map((value) => ({
        value,
        label: value,
        count: facets?.category[value],
      })),
    },
    {
      key: 'date',
      header: 'Date',
      sortable: true,
      hideable: true,
      sortValue: (t) => t.date,
      cell: (t) => formatDate(t.date, 'medium'),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'end',
      sortable: true,
      sortValue: (t) => t.amountMinor,
      cell: (t) => createElement(AmountCell, { t }),
      csv: (t) => t.amountMinor / 100,
      footer: (rows) => createElement(AmountFooter, { rows, label: totalLabel }),
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      hideable: true,
      facet: true,
      facetLabel: (v) => (isStatus(v) ? STATUS_LABEL[v] : v),
      facetOptions: TRANSACTION_STATUSES.map((value) => ({
        value,
        label: STATUS_LABEL[value],
        count: facets?.status[value],
      })),
      cell: (t) => createElement(StatusCell, { t, reviewed: reviewed.has(t.id) }),
    },
  ];
}

/** The CSV adds the id, which the table does not show. */
export const ID_COLUMN: Column<Transaction> = { key: 'id', header: 'ID' };
