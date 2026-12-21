import { apiPaths } from '~/core/api';
import { tablePrefetch } from '../pages/table/query';

/* The GET API calls each page makes on its first render, as paths relative to the API base
   (`apiPaths`), worked out from the request's address. A server render (entry-server.tsx) answers
   them ahead of the browser, in process and as the signed-in person, and embeds the answers; the
   page reads them with `useApiQuery(load, key, fromServer(path))` and so draws with data on its
   first paint. A route left out renders its loading state and fetches in the browser. Each is
   pure and cheap (it runs on every request for the route) and must not import the page.

   Only the server imports this file, so the browser's first load carries none of it: the path
   builders and the table's query reader are about 1.8 kB gzip. */
export const SERVER_PREFETCH: Readonly<Record<string, (url: URL) => readonly string[]>> = {
  home: () => [
    apiPaths.kpis(30),
    apiPaths.revenue(30, true),
    apiPaths.categories,
    apiPaths.transactions,
    apiPaths.activity,
  ],
  table: tablePrefetch,
};
