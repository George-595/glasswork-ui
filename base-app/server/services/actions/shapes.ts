import { dateTime } from '@glassyard/server/schema';
import { TRANSACTION_CATEGORIES, TRANSACTION_STATUSES } from '../../../lib/transactions.ts';
import { AGENT_VISUAL_OR_NULL, VISUAL_TOOLS } from './visuals.ts';

/* Shapes more than one action returns, written once (docs/CONTRACT.md). Each is what `run`
   sends, not what `shared/api.ts` names it: the run is the truth. A shape used by one file stays
   in that file. Nothing here may carry a secret (a hash, a token, a stored raw input). */

/** A person as the admin pages and the user actions show them. */
export const USER = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    role: { type: 'string', enum: ['admin', 'editor', 'viewer'] },
    status: { type: 'string', enum: ['active', 'invited', 'suspended'] },
    team: { type: 'string' },
    createdAt: dateTime(),
    lastActiveAt: dateTime(),
    avatarUrl: {
      anyOf: [{ type: 'string' }, { type: 'null' }],
      description: '`/api/files/<id>` while the user has a picture, null without one',
    },
  },
  required: ['id', 'name', 'email', 'role', 'status', 'team', 'createdAt', 'lastActiveAt'],
  additionalProperties: false,
} as const;

export const CATEGORY = { type: 'string', enum: TRANSACTION_CATEGORIES } as const;
export const TRANSACTION_STATUS = { type: 'string', enum: TRANSACTION_STATUSES } as const;

/** One transaction as stored (money in pence). */
export const TRANSACTION = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    date: dateTime(),
    customer: { type: 'string' },
    description: { type: 'string' },
    category: CATEGORY,
    amountMinor: { type: 'integer', description: 'pence' },
    currency: { type: 'string', enum: ['GBP'] },
    status: TRANSACTION_STATUS,
  },
  required: [
    'id',
    'date',
    'customer',
    'description',
    'category',
    'amountMinor',
    'currency',
    'status',
  ],
  additionalProperties: false,
} as const;

export const LABEL_VALUE = {
  type: 'object',
  properties: { label: { type: 'string' }, value: { type: 'number' } },
  required: ['label', 'value'],
  additionalProperties: false,
} as const;

/** The settings a person may see: every key they may read is present, the others are absent.
    A key added to the settings registry (`services/settings.ts`) must be added here too: the
    shape is closed, so the output check refuses a reply with a key it does not list. */
export const SETTINGS = {
  type: 'object',
  properties: {
    'workspace.name': { type: 'string' },
    'maintenance.enabled': { type: 'boolean' },
    'maintenance.message': { type: 'string' },
    'agents.enabled': { type: 'boolean', description: 'admins only' },
    'errors.quiet_hours': {
      type: 'string',
      description: 'admins only; "HH:MM-HH:MM" or empty for none',
    },
    'errors.quiet_zone': { type: 'string', description: 'admins only; an IANA time zone name' },
  },
  additionalProperties: false,
} as const;

/** A saved view as the Views page reads it, drawn fresh from the database. */
export const SAVED_VIEW = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    tool: { type: 'string', enum: VISUAL_TOOLS },
    createdAt: dateTime(),
    visual: AGENT_VISUAL_OR_NULL,
    error: {
      type: 'string',
      description: 'why the view could not be drawn, when `visual` is null',
    },
  },
  required: ['id', 'title', 'tool', 'createdAt', 'visual'],
  additionalProperties: false,
} as const;
