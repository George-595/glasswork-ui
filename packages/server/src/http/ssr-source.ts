import { readFile } from 'node:fs/promises';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SsrModule, SsrSource } from './ssr.ts';

/* Where the server render's code comes from.

   - `distSource`: production. `npm run build` wrote the browser bundle (dist/client, with the
     index.html to wrap pages in) and the server render (dist/server/entry-server.js). Both are
     read once and kept.
   - `viteSource`: development. Vite runs INSIDE this process in middleware mode (`appType:
     'custom'`), so `npm run dev` server-renders exactly as production does, with hot module
     replacement over the same port, and /api on the same origin. Source files are loaded through
     it on every request (it caches, and reloads what changed), and index.html goes through
     Vite's transform, which adds its client script. `vite` is a development dependency and is
     only imported here, in development.

   Both give the SSR handler (ssr.ts) the same two things: the module and the template. */

export function distSource(dist: { client: string; server: string }): SsrSource {
  let loaded: Promise<{ module: SsrModule; template: string }> | undefined;
  return {
    load() {
      loaded ??= (async () => {
        const template = await readFile(join(dist.client, 'index.html'), 'utf8');
        const module = (await import(
          pathToFileURL(join(dist.server, 'entry-server.js')).href
        )) as SsrModule;
        return { module, template };
      })().catch((err: unknown) => {
        loaded = undefined; // not cached: the next request tries again
        throw err;
      });
      return loaded;
    },
  };
}

/** Loads the server render once the first reply is over, so the first page after a start does not
    wait for it. A server that sleeps when idle is often woken by something other than a page (a
    health check, an API call, a crawler), and the person's page follows. Not at `listen`: the load
    blocks the event loop, and the request that woke the server would wait behind it. A failure is
    left for the first page to meet, which tries again. */
export function preloadAfterFirstReply(server: Server, source: SsrSource): void {
  server.once('request', (_req, res: ServerResponse) => {
    res.once('close', () => {
      setImmediate(() => void source.load('/').catch(() => undefined));
    });
  });
}

/** The part of a Vite server this module uses, so an app without Vite still type-checks. */
export interface ViteLike {
  transformIndexHtml(url: string, html: string): Promise<string>;
  ssrLoadModule(url: string): Promise<Record<string, unknown>>;
  ssrFixStacktrace(error: Error): void;
}

/** The source for a Vite server in middleware mode (`appType: 'custom'`) rooted at `root`. */
export function viteSource(vite: ViteLike, root: string): SsrSource {
  return {
    async load(url) {
      const raw = await readFile(join(root, 'index.html'), 'utf8');
      const template = await vite.transformIndexHtml(url, raw);
      const module = (await vite.ssrLoadModule('/src/entry-server.tsx')) as unknown as SsrModule;
      return { module, template };
    },
    fixStacktrace(error) {
      vite.ssrFixStacktrace(error);
    },
  };
}

export interface ViteDev {
  /** Vite's middleware (modules, HMR client, public files) as a handler: true when it answered. */
  middleware: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  source: SsrSource;
  close: () => Promise<void>;
}

/** Starts Vite in middleware mode on `server` (its HMR socket shares the port). */
export async function startViteDev(server: Server, root: string): Promise<ViteDev> {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root,
    appType: 'custom',
    // 'runner' loads vite.config.ts in memory; the default bundles it to node_modules/.vite-temp,
    // a file `node --watch` sees, so each start would restart the server in a loop
    configLoader: 'runner',
    server: { middlewareMode: true, ws: { server } },
  });
  return {
    middleware: (req, res) =>
      new Promise<boolean>((resolve, reject) => {
        const answered = () => resolve(true);
        res.once('close', answered);
        vite.middlewares(req, res, (err?: unknown) => {
          res.off('close', answered);
          if (err) reject(err instanceof Error ? err : new Error(String(err)));
          else resolve(false);
        });
      }),
    source: viteSource(vite, root),
    close: () => vite.close(),
  };
}
