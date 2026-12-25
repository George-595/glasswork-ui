import type { RequestContext, Route } from '@glassyard/server/http';

/* POST /api/dev/throw: a deliberate crash, so error capture can be proven on a local run
   (ERRORS_DEV_THROW=true; the env refuses the flag in production, so this route cannot exist
   there). Admin only. It throws a plain TypeError or RangeError from a named function: the group
   shows that function and the route template, and nothing else. */
export const DEV_THROW_INPUT = {
  type: 'object',
  properties: { kind: { type: 'string', enum: ['type', 'range'] } },
  required: ['kind'],
  additionalProperties: false,
} as const;

function devThrowTypeError(): never {
  throw new TypeError('dev throw');
}

function devThrowRangeError(): never {
  throw new RangeError('dev throw');
}

export const devThrowRoute: Route = {
  method: 'POST',
  path: '/api/dev/throw',
  auth: 'admin',
  input: { json: DEV_THROW_INPUT },
  handler: async (ctx: RequestContext): Promise<void> => {
    const body = ctx.body as { kind: 'type' | 'range' };
    if (body.kind === 'range') devThrowRangeError();
    devThrowTypeError();
  },
};
