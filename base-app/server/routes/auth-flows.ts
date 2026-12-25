import type { Route } from '@glassyard/server/http';
import { defineRoute, sendJson } from '@glassyard/server/http';
import type {
  AcceptInviteResponse,
  ForgotPasswordResponse,
  InviteInfoResponse,
  ResetPasswordResponse,
} from '../../shared/api.ts';
import type { Services } from '../services/index.ts';
import { clientIp, sessionCookie, userAgentOf } from './auth.ts';
import { call } from './errors.ts';

/* The public sign-in flows that start from a link in an email or a forgotten password:
   accepting an invitation, asking for a reset link, using one. The rules live in
   services/credentials.ts; these handlers parse, call and write. A token in a path is redacted
   from the request log (infra/http/server.ts). */
export function createAuthFlowRoutes(services: Services, opts: { cookieSecure: boolean }): Route[] {
  const cookie = (value: string, maxAgeSec: number) =>
    sessionCookie(value, maxAgeSec, opts.cookieSecure);

  return [
    {
      method: 'GET',
      path: '/api/auth/invite/:token',
      auth: 'public',
      handler: async (ctx) => {
        const invite = await call(() =>
          services.credentials.inviteInfo(ctx.params.token ?? '', clientIp(ctx)),
        );
        sendJson(ctx.res, 200, { ok: true, invite } satisfies InviteInfoResponse);
      },
    },
    defineRoute({
      method: 'POST',
      path: '/api/auth/accept-invite',
      auth: 'public',
      input: {
        json: {
          type: 'object',
          properties: {
            token: { type: 'string', maxLength: 200 },
            name: { type: 'string', maxLength: 400 },
            password: { type: 'string', maxLength: 1024 },
          },
          required: ['token', 'name', 'password'],
        },
        maxBytes: 8 * 1024,
      },
      handler: async (ctx) => {
        const { token, name, password } = ctx.body;
        const signedIn = await call(() =>
          services.credentials.acceptInvite(
            { token, name, password },
            clientIp(ctx),
            userAgentOf(ctx),
          ),
        );
        sendJson(ctx.res, 200, { ok: true, user: signedIn.user } satisfies AcceptInviteResponse, {
          'set-cookie': cookie(signedIn.token, signedIn.maxAgeSec),
        });
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/api/auth/forgot-password',
      auth: 'public',
      input: {
        json: {
          type: 'object',
          properties: {
            email: { type: 'string', maxLength: 254 },
          },
          required: ['email'],
        },
        maxBytes: 2 * 1024,
      },
      handler: async (ctx) => {
        const { email } = ctx.body;
        await call(() => services.credentials.forgotPassword(email, clientIp(ctx)));
        // 202 and this exact body, whether or not the address has an account
        sendJson(ctx.res, 202, { ok: true } satisfies ForgotPasswordResponse);
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/api/auth/reset-password',
      auth: 'public',
      input: {
        json: {
          type: 'object',
          properties: {
            token: { type: 'string', maxLength: 200 },
            password: { type: 'string', maxLength: 1024 },
          },
          required: ['token', 'password'],
        },
        maxBytes: 8 * 1024,
      },
      handler: async (ctx) => {
        const { token, password } = ctx.body;
        const signedIn = await call(() =>
          services.credentials.resetPassword({ token, password }, clientIp(ctx), userAgentOf(ctx)),
        );
        sendJson(ctx.res, 200, { ok: true, user: signedIn.user } satisfies ResetPasswordResponse, {
          'set-cookie': cookie(signedIn.token, signedIn.maxAgeSec),
        });
      },
    }),
  ];
}
