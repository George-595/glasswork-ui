import type { ErrorStore } from '@glassyard/server/errors';
import { dateTime } from '@glassyard/server/schema';
import { ServiceError } from '../errors.ts';
import { type Action, defineAction } from './define.ts';

/* The Errors page's three actions (WT2 draws the page; an admin's own connection can use them
   too once its cap is raised to admin). None is `sensitive`: an error group holds no message,
   input or person, only a route template or job kind, a safe error type, in-app frames, counts,
   times, the release and the latest trace ids (the package README, "What is never stored").
   None is for a model: `agent: false` on all three, so the in-app assistant is never offered them
   (an admin's chat would otherwise read the groups, and an admin-capped MCP connection would
   list them and could mute an alert). They are the person's page. */

const FINGERPRINT = { type: 'string', pattern: '^[0-9a-f]{32}$', description: '32 hex' } as const;
const nullable = <const S extends { readonly type: 'string' }>(s: S) =>
  ({ anyOf: [s, { type: 'null' }] }) as const;
const nullableTime = { anyOf: [dateTime(), { type: 'null' }] } as const;
const STATUS = { type: 'string', enum: ['open', 'resolved', 'muted'] } as const;

const GROUP_PROPS = {
  fingerprint: FINGERPRINT,
  fingerprintVersion: { type: 'integer' },
  source: { type: 'string', enum: ['http', 'job', 'action', 'ssr', 'stream', 'process'] },
  location: { type: 'string', description: 'a route template, job kind or action name' },
  errorType: { type: 'string', description: 'a class name or code, never a message' },
  frames: { type: 'array', items: { type: 'string' }, description: 'in-app frames, no line' },
  status: STATUS,
  count: { type: 'integer' },
  firstSeenAt: dateTime(),
  lastSeenAt: dateTime(),
  firstRelease: nullable({ type: 'string' }),
  lastRelease: nullable({ type: 'string' }),
  lastTraceId: nullable({ type: 'string' }),
  lastSpanId: nullable({ type: 'string' }),
  lastRequestId: nullable({ type: 'string' }),
  lastAlertAt: nullableTime,
} as const;
const GROUP_REQUIRED = [
  'fingerprint',
  'fingerprintVersion',
  'source',
  'location',
  'errorType',
  'frames',
  'status',
  'count',
  'firstSeenAt',
  'lastSeenAt',
  'firstRelease',
  'lastRelease',
  'lastTraceId',
  'lastSpanId',
  'lastRequestId',
  'lastAlertAt',
] as const;
const GROUP = {
  type: 'object',
  properties: GROUP_PROPS,
  required: GROUP_REQUIRED,
  additionalProperties: false,
} as const;

const SPAN = {
  type: 'object',
  properties: {
    traceId: { type: 'string' },
    spanId: { type: 'string' },
    parentSpanId: nullable({ type: 'string' }),
    name: { type: 'string', description: 'a route template, job kind or query summary' },
    kind: { type: 'string' },
    startTime: { type: 'number', description: 'milliseconds on the process clock' },
    endTime: { type: 'number' },
    status: { type: 'string' },
    attributes: { type: 'object', description: 'allow-listed keys only; never a value of ours' },
  },
  required: [
    'traceId',
    'spanId',
    'parentSpanId',
    'name',
    'kind',
    'startTime',
    'endTime',
    'status',
    'attributes',
  ],
  additionalProperties: false,
} as const;

const ALERT = {
  type: 'object',
  properties: {
    reason: { type: 'string', enum: ['new', 'regressed', 'rising'] },
    status: { type: 'string', enum: ['pending', 'sending', 'sent', 'failed', 'in_app'] },
    createdAt: dateTime(),
    dueAt: dateTime(),
    finishedAt: nullableTime,
    release: nullable({ type: 'string' }),
  },
  required: ['reason', 'status', 'createdAt', 'dueAt', 'finishedAt', 'release'],
  additionalProperties: false,
} as const;

/* The store's readonly arrays as the schema's plain ones. */
const plain = <G extends { frames: readonly string[] }>(g: G) => ({ ...g, frames: [...g.frames] });

export function errorActions(deps: { errors: Pick<ErrorStore, 'list' | 'get' | 'setStatus'> }) {
  const { errors } = deps;
  const actions: Action[] = [
    defineAction({
      name: 'list_errors',
      title: 'List errors',
      description:
        'The error groups, newest first, without their sample spans. status: open, resolved or muted. For the next page pass the last group’s lastSeenAt as before and its fingerprint as beforeFingerprint. limit is 1 to 100.',
      effect: 'read',
      role: 'admin',
      agent: false,
      http: { method: 'GET', path: '/api/admin/errors' },
      input: {
        type: 'object',
        properties: {
          status: STATUS,
          before: { type: 'string', maxLength: 40 },
          beforeFingerprint: FINGERPRINT,
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        },
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { groups: { type: 'array', items: GROUP } },
        required: ['groups'],
        additionalProperties: false,
      },
      run: async (_ctx, i) => ({
        groups: (
          await errors.list({
            ...(i.status ? { status: i.status } : {}),
            ...(i.before ? { before: i.before } : {}),
            ...(i.beforeFingerprint ? { beforeFingerprint: i.beforeFingerprint } : {}),
            limit: i.limit ?? 50,
          })
        ).map(plain),
      }),
      summary: (r) => `${r.groups.length} error groups`,
    }),
    defineAction({
      name: 'get_error',
      title: 'Open an error',
      description:
        'One error group with the spans of its latest failed request or job and its last 20 alerts.',
      effect: 'read',
      role: 'admin',
      agent: false,
      http: { method: 'GET', path: '/api/admin/errors/:fingerprint' },
      input: {
        type: 'object',
        properties: { fingerprint: FINGERPRINT },
        required: ['fingerprint'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          ...GROUP_PROPS,
          sample: { type: 'array', items: SPAN },
          alerts: { type: 'array', items: ALERT },
        },
        required: [...GROUP_REQUIRED, 'sample', 'alerts'],
        additionalProperties: false,
      },
      run: async (_ctx, i) => {
        const group = await errors.get(i.fingerprint);
        if (!group) throw new ServiceError('not_found', 'error_not_found', 'No such error group.');
        return {
          ...plain(group),
          sample: group.sample.map((s) => ({ ...s, attributes: { ...s.attributes } })),
          alerts: group.alerts.map((a) => ({ ...a })),
        };
      },
    }),
    defineAction({
      name: 'set_error_status',
      title: 'Change an error’s status',
      description:
        'Mark an error group open, resolved or muted. `from` is the status you saw: if someone changed it first, nothing changes and `changed` is false. A resolved group that is seen again alerts again; a muted one never does.',
      effect: 'write',
      role: 'admin',
      agent: false,
      idempotent: true,
      http: { method: 'POST', path: '/api/admin/errors/:fingerprint/status', bodyLimitBytes: 1024 },
      input: {
        type: 'object',
        properties: { fingerprint: FINGERPRINT, from: STATUS, to: STATUS },
        required: ['fingerprint', 'from', 'to'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          changed: {
            type: 'boolean',
            description:
              'false: someone changed it first, nothing was done (named `changed`: an object output may not have an `ok`, the reply has its own)',
          },
        },
        required: ['changed'],
        additionalProperties: false,
      },
      run: async (_ctx, i) => {
        return { changed: await errors.setStatus(i.fingerprint, i.from, i.to) };
      },
    }),
  ];
  return actions;
}
