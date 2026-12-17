import { actionBodyLimit } from '@apps/server/actions';
import type { RequestContext, Route } from '@apps/server/http';
import { HttpError, readJsonBody, sendJson } from '@apps/server/http';
import type { ActionRunResponse, ActionsResponse } from '../../shared/api.ts';
import type { Services } from '../services/index.ts';
import { clientIp, sessionToken } from './auth.ts';
import { call } from './errors.ts';

/* Actions over HTTP: the page half of "define it once" (services/actions/define.ts). A page
   runs an action with POST /api/actions/:name { input }; the assistant runs the same action as
   a tool. The registry checks the role and the input, so this file only reads the body.
   GET /api/actions lists what the caller may run. This is the generic door; an action with an
   `http` binding is also mounted at its own REST route (routes/index.ts), where the pages call it. */

const MAX_BODY_BYTES = 64 * 1024;

function principalOf(ctx: RequestContext) {
  if (!ctx.principal) throw new HttpError(401, 'unauthenticated', 'Sign in to use this.');
  return ctx.principal;
}

export function actionDoorRoutes(services: Services): Route[] {
  return [
    {
      method: 'GET',
      path: '/api/actions',
      auth: 'user',
      handler: async (ctx) => {
        const user = principalOf(ctx);
        sendJson(ctx.res, 200, {
          ok: true,
          actions: services.actions.list(user).map((a) => ({
            name: a.name,
            title: a.title,
            description: a.description,
            effect: a.effect,
            confirm: a.confirm,
          })),
        } satisfies ActionsResponse);
      },
    },
    {
      method: 'POST',
      path: '/api/actions/:name',
      auth: 'user',
      input: { custom: 'The body limit is per action, and the registry checks the input' },
      handler: async (ctx) => {
        const user = principalOf(ctx);
        // per action: only one with a file field takes more than the ordinary limit
        const named = services.actions.all.find((a) => a.name === ctx.params.name);
        const raw = await readJsonBody(
          ctx.req,
          named ? actionBodyLimit(named, MAX_BODY_BYTES) : MAX_BODY_BYTES,
        );
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          throw new HttpError(400, 'invalid_body', 'Send { "input": { … } }.');
        }
        const input = (raw as { input?: unknown }).input ?? {};
        const token = sessionToken(ctx.req.headers.cookie);
        const outcome = await call(() =>
          services.actions.run(
            {
              user,
              ip: clientIp(ctx),
              now: new Date(),
              actor: { kind: 'person' },
              ...(token ? { sessionToken: token } : {}),
            },
            ctx.params.name ?? '',
            input,
          ),
        );
        sendJson(ctx.res, 200, {
          ok: true,
          result: outcome.result,
          ...(outcome.summary ? { summary: outcome.summary } : {}),
          ...(outcome.visual ? { visual: outcome.visual } : {}),
        } satisfies ActionRunResponse);
      },
    },
  ];
}
