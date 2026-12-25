import { createActionClient, type SendRequest } from '@glassyard/server/client';
import type { ActionContract, ActionInput, ActionName } from '../../../shared/contract.gen';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut, apiPutFile } from './client';
import { ACTION_ROUTES } from './routes.gen';

/* The typed call of every action (docs/CONTRACT.md 2c). `ACTION_ROUTES` and `ActionContract` are
   generated from the actions (`npm run contract:update`), so a page calls
   `actions.call('mark_notification_read', { id })` and gets the type the server's schema says.
   `send` is this app's own transport: the route table's paths carry `/api`, which `apiBase`
   already supplies, and every failure is the same `ApiError` as for any other call. A file a GET
   answers is not read here: build its URL with `actions.path`. */
const stripApi = (path: string): `/${string}` => path.replace(/^\/api(?=\/)/, '') as `/${string}`;

async function send({ method, path: full, json, file }: SendRequest): Promise<unknown> {
  const path = stripApi(full);
  if (method === 'GET') return apiGet(path);
  if (method === 'DELETE') return apiDelete(path);
  if (file) return apiPutFile(path, file);
  return (method === 'POST' ? apiPost : method === 'PUT' ? apiPut : apiPatch)(path, json ?? {});
}

/* The generated `ActionContract` is an interface, which has no index signature; a mapped copy is
   the same type with one, as `createActionClient` asks. */
type Contract = { [N in keyof ActionContract]: ActionContract[N] };

export const actions = createActionClient<Contract>(ACTION_ROUTES, send);

/** The URL a GET action answers, relative to the API base (an SSR cache key, a link). */
export function actionPath<N extends ActionName>(name: N, input: ActionInput<N>): `/${string}` {
  return stripApi(actions.path(name, input));
}
