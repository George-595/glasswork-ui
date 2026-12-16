import type { RequestContext, Route } from '@apps/server/http';
import { HttpError, sendJson } from '@apps/server/http';
import type { AvatarResponse, SessionUser } from '../../shared/api.ts';
import { AVATAR_MAX_BYTES, type Services } from '../services/index.ts';
import { clientIp } from './auth.ts';
import { declaredLength, drainBody, rawBody } from './body.ts';
import { call } from './errors.ts';

/* The one account route that is not an action: the avatar upload, a binary body (the rest of
   the account is in services/actions/account.ts). About the caller only. */
const me = (ctx: RequestContext): SessionUser => {
  if (!ctx.principal) throw new HttpError(401, 'unauthenticated', 'Sign in to use this.');
  return ctx.principal;
};

export function createAccountRoutes(services: Services): Route[] {
  return [
    {
      method: 'PUT',
      path: '/api/account/avatar',
      auth: 'user',
      handler: async (ctx) => {
        let avatarUrl: string;
        try {
          avatarUrl = await call(() =>
            services.files.uploadAvatar(
              me(ctx),
              {
                contentType: ctx.req.headers['content-type'],
                contentLength: declaredLength(ctx.req),
                body: rawBody(ctx.req),
              },
              clientIp(ctx),
            ),
          );
        } catch (err) {
          // The body may be unread or half read: tell the client to stop sending it, after
          // reading what is left (up to 4x the cap, as readJsonBody does) so the answer is not
          // lost to a reset.
          if (err instanceof HttpError && [400, 413, 415].includes(err.status)) {
            await drainBody(ctx.req, AVATAR_MAX_BYTES * 4);
            throw new HttpError(err.status, err.code, err.message, true);
          }
          throw err;
        }
        sendJson(ctx.res, 200, { ok: true, avatarUrl } satisfies AvatarResponse);
      },
    },
  ];
}
