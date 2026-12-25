import type { Route } from '@glassyard/server/http';
import { HttpError } from '@glassyard/server/http';
import type { Services } from '../services/index.ts';

/* The one platform route that is not an action: the local-development test link of a queued
   email. It answers with a redirect (the Mail page opens it as a plain link), which a JSON
   action cannot, and it hands out a sign-in link, so it is the person's to follow in the
   app (settings, the outbox and the jobs queue are in services/actions/platform.ts).

     GET /api/admin/emails/:id/dev-link  admin  local development only */
export function platformRoutes(services: Services): Route[] {
  const { outbox } = services;
  return [
    {
      method: 'GET',
      path: '/api/admin/emails/:id/dev-link',
      auth: 'admin',
      handler: async (ctx) => {
        const url = await outbox.devLink(ctx.params.id ?? '');
        if (!url)
          throw new HttpError(404, 'dev_link_unavailable', 'No local test link is available.');
        ctx.res.writeHead(303, { location: url, 'cache-control': 'private, no-store' });
        ctx.res.end();
      },
    },
  ];
}
