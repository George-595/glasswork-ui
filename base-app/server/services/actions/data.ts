import type { Category, TransactionStatus, TransactionsQuery } from '../../../shared/api.ts';
import type { DataService } from '../data.ts';
import type { ViewsService } from '../views.ts';
import { type Action, defineAction } from './define.ts';
import { LABEL_VALUE, SAVED_VIEW, TRANSACTION, TRANSACTION_STATUS } from './shapes.ts';

/* What the dashboard, the table and the Views page read, as actions with the REST route each
   page already calls. The shapes are the routes' own (`{ transactions }`, `{ breakdown }`...),
   so the page and an agent get the same answer. The services keep the rules (page ranges, which
   statuses exist), so their error codes stay the contract. The assistant's own, friendlier
   readers (search_transactions, query_data) are in catalog.ts. */
const NO_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const;

/* A repeatable, comma-separated list: ?status=paid,failed&status=pending. */
const list = (values: readonly string[] | undefined): string[] | undefined =>
  values
    ? values
        .flatMap((v) => v.split(','))
        .map((v) => v.trim())
        .filter((v) => v !== '')
    : undefined;

/* One transaction, and the two replies of list_transactions: with no table parameter every
   transaction (`{ transactions }`), with any of them one page with its total and facet counts.
   Both branches refuse unknown fields, so a page is never mistaken for the plain list and a
   checker that keeps the first matching branch cannot strip the page's total. */
const MAP_POINT = {
  type: 'object',
  properties: {
    date: { type: 'string', format: 'date', description: 'YYYY-MM-DD' },
    value: { type: 'number' },
  },
  required: ['date', 'value'],
  additionalProperties: false,
} as const;
const count = { type: 'integer' } as const;
const FACETS = {
  type: 'object',
  properties: {
    status: {
      type: 'object',
      properties: { paid: count, pending: count, failed: count, refunded: count },
      required: ['paid', 'pending', 'failed', 'refunded'],
      additionalProperties: false,
    },
    category: {
      type: 'object',
      properties: {
        Software: count,
        Hardware: count,
        Services: count,
        Travel: count,
        Office: count,
      },
      required: ['Software', 'Hardware', 'Services', 'Travel', 'Office'],
      additionalProperties: false,
    },
  },
  required: ['status', 'category'],
  additionalProperties: false,
} as const;

const TRANSACTIONS_OUTPUT = {
  anyOf: [
    {
      type: 'object',
      properties: { transactions: { type: 'array', items: TRANSACTION } },
      required: ['transactions'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        transactions: { type: 'array', items: TRANSACTION },
        total: { type: 'integer', description: 'rows matching every filter' },
        page: { type: 'integer' },
        pageSize: { type: 'integer' },
        facets: FACETS,
      },
      required: ['transactions', 'total', 'page', 'pageSize', 'facets'],
      additionalProperties: false,
    },
  ],
} as const;

export function dataActions(deps: { data: DataService; views: ViewsService }): Action[] {
  const { data, views } = deps;
  return [
    defineAction({
      name: 'list_transactions',
      title: 'List transactions',
      description:
        'The transactions table. With no input, every transaction; with any of page, pageSize (1 to 100), sort (keys such as -date, amount, customer), q, status, category, from or before, one filtered page with its total and facet counts.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/transactions' },
      input: {
        type: 'object',
        properties: {
          page: { type: 'integer', description: 'from 1' },
          pageSize: { type: 'integer', description: '1 to 100, default 25' },
          sort: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 10 },
          q: { type: 'string', maxLength: 500, description: 'text in the customer or description' },
          status: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 20 },
          category: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 20 },
          from: { type: 'string', maxLength: 40, description: 'on or after this date or instant' },
          before: { type: 'string', maxLength: 40, description: 'before this date or instant' },
        },
        additionalProperties: false,
      },
      output: TRANSACTIONS_OUTPUT,
      async run(_ctx, i) {
        // No table parameter at all: everything, as the dashboard's table has always had it.
        if (Object.keys(i).length === 0) return { transactions: await data.transactions() };
        const query: { -readonly [K in keyof TransactionsQuery]: TransactionsQuery[K] } = {};
        if (i.page !== undefined) query.page = i.page;
        if (i.pageSize !== undefined) query.pageSize = i.pageSize;
        const sort = list(i.sort);
        if (sort) query.sort = sort;
        if (i.q !== undefined) query.q = i.q;
        const status = list(i.status);
        if (status) query.status = status as TransactionStatus[];
        const category = list(i.category);
        if (category) query.category = category as Category[];
        if (i.from !== undefined) query.from = i.from;
        if (i.before !== undefined) query.before = i.before;
        return data.transactionsPage(query);
      },
      summary: (r) => `${r.transactions.length} transactions`,
    }),
    defineAction({
      name: 'get_transaction_detail',
      title: 'Open a transaction record',
      description: 'One transaction as stored, with the same customer’s other recent ones.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/transactions/:id' },
      input: {
        type: 'object',
        properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          transaction: TRANSACTION,
          relatedCount: {
            type: 'integer',
            description: 'all of the customer’s other transactions',
          },
          related: { type: 'array', items: TRANSACTION, description: 'at most 5, newest first' },
        },
        required: ['transaction', 'relatedCount', 'related'],
        additionalProperties: false,
      },
      run: (_ctx, i) => data.transaction(i.id),
    }),
    defineAction({
      name: 'get_revenue',
      title: 'Read revenue and costs',
      description:
        'Daily revenue and costs for the last 7, 30, 60 or 90 days (default 90); compare adds the days before for revenue.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/metrics/revenue' },
      input: {
        type: 'object',
        properties: {
          days: { type: 'integer', enum: [7, 30, 60, 90] },
          compare: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          revenue: { type: 'array', items: MAP_POINT, description: 'pence per day, oldest first' },
          costs: { type: 'array', items: MAP_POINT, description: 'pence per day, oldest first' },
          previousRevenue: {
            type: 'array',
            items: MAP_POINT,
            description: 'with compare: the same number of days just before',
          },
        },
        required: ['revenue', 'costs'],
        additionalProperties: false,
      },
      run: (_ctx, i) => data.revenue(i.days ?? 90, i.compare === true),
    }),
    defineAction({
      name: 'get_category_totals',
      title: 'Read totals by category',
      description: 'The transaction total in each category.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/metrics/categories' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { categories: { type: 'array', items: LABEL_VALUE } },
        required: ['categories'],
        additionalProperties: false,
      },
      run: async () => ({ categories: await data.categories() }),
    }),
    defineAction({
      name: 'get_signups',
      title: 'Read signups',
      description: 'Signups by source.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/metrics/signups' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { signups: { type: 'array', items: LABEL_VALUE, description: '12 months' } },
        required: ['signups'],
        additionalProperties: false,
      },
      run: async () => ({ signups: await data.signups() }),
    }),
    defineAction({
      name: 'get_spend_by_status',
      title: 'Read spend by status',
      description: 'Spend per category, split by transaction status.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/metrics/spend-by-status' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: {
          breakdown: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                status: TRANSACTION_STATUS,
                data: { type: 'array', items: LABEL_VALUE, description: 'one per category' },
              },
              required: ['status', 'data'],
              additionalProperties: false,
            },
          },
        },
        required: ['breakdown'],
        additionalProperties: false,
      },
      run: async () => ({ breakdown: await data.spendByStatus() }),
    }),
    defineAction({
      name: 'list_views',
      title: 'List saved views',
      description: 'The person’s saved views, each drawn fresh from the database.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/views' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { views: { type: 'array', items: SAVED_VIEW } },
        required: ['views'],
        additionalProperties: false,
      },
      run: async (ctx) => ({ views: await views.list(ctx.user) }),
      summary: (r) => `${r.views.length} views`,
    }),
  ];
}
