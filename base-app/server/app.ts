import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbClient, migrate, verifySchema } from '@apps/server/db';
import {
  type ApiDeps,
  createApiServer,
  createShield,
  createSsrHandler,
  createStaticHandler,
  distSource,
  preloadAfterFirstReply,
  type SsrSource,
  startViteDev,
  type ViteDev,
} from '@apps/server/http';
import { createLogger, errorFields, type Logger } from '@apps/server/log';
import { createMailTransport } from '@apps/server/mail';
import { createLocalFileStorage } from '@apps/server/storage';
import {
  DEMO_LOGIN,
  DEV_ADMIN_PASSWORD,
  describeEnv,
  isLoopbackHost,
  type ServerEnv,
} from './config/env.ts';
import { MIGRATION_SETS } from './infra/db/migrations/index.ts';
import { createLlmClient } from './infra/llm/index.ts';
import { clientIp, sessionToken, setTrustProxy } from './routes/auth.ts';
import { createDemoGate } from './routes/demo.ts';
import { createRoutes } from './routes/index.ts';
import { createMaintenanceGate } from './routes/maintenance.ts';
import { createServices, seedIfEmpty } from './services/index.ts';

/* The wiring, shared by the two ways this app runs:
   - server/main.ts: a long-lived Node process that listens on a port and polls the job queue
     (the Docker image, `npm run dev`);
   - api/index.ts: a Vercel function, where the same http.Server is never bound to a port; each
     invocation hands its request to it.
   createApp does env, then the database, then services, routes and the HTTP server. It neither
   listens nor starts the job runner. What it does to the schema depends on who is asking:
   - 'migrate' (server/main.ts: Docker, `npm run dev`): applies pending migrations under a lock
     (safe with several containers) and seeds the admin, and the demo data in development;
   - 'verify' (api/index.ts, a Vercel function): only reads schema_migrations and throws
     SchemaBehindError when a migration is pending. The deploy migrated and seeded already
     (server/cli/migrate.ts), so a cold start never runs DDL or writes. */
export type SchemaMode = 'migrate' | 'verify';

export interface App {
  env: ServerEnv;
  log: Logger;
  db: Awaited<ReturnType<typeof createDbClient>>;
  services: ReturnType<typeof createServices>;
  server: Server;
  /** Development only (`ssr: 'dev'`): Vite running inside this process. Close it at shutdown. */
  dev?: ViteDev | undefined;
}

export async function createApp(
  env: ServerEnv,
  opts: {
    schema?: SchemaMode;
    /** Who answers page requests (config/env.ts `ssr`). Default 'off': the API (and, when
        `env.serveDist`, the built client's files) only - what a test or a function wants. */
    ssr?: ServerEnv['ssr'];
    /** How each action's web result is compared with its declared `output` (default 'off'). */
    outputCheck?: 'off' | 'log' | 'throw';
    /** The security headers on every response, not only the page. server/main.ts gives it in
        production; a host that sets its own (vercel.json) or plain-http development does not. */
    securityDefaults?: ApiDeps['securityDefaults'];
  } = {},
): Promise<App> {
  const schema = opts.schema ?? 'migrate';
  const ssr = opts.ssr ?? 'off';
  const log = createLogger({ level: env.logLevel });
  log.info('config', describeEnv(env));

  const db = await createDbClient(env.databaseUrl, { poolMax: env.dbPoolMax });
  if (schema === 'migrate') {
    const applied = await migrate(db, MIGRATION_SETS);
    log.info('migrations', { applied, driver: db.driver });

    const seed = await seedIfEmpty(db, {
      adminEmail: env.auth.adminEmail,
      adminPassword: env.auth.adminPassword,
      seedDemoData: !env.production || env.demo,
      ...(env.demo ? { demoLogin: { ...DEMO_LOGIN } } : {}),
    });
    log.info('seed', { tables: seed.seeded, admin: seed.admin });
    if (env.production && env.databaseUrl.includes(':memory:')) {
      log.warn(
        'DATABASE_URL is an in-memory database: every restart loses all users and sessions.',
      );
    }
  } else {
    try {
      await verifySchema(db, MIGRATION_SETS, { warn: (msg, fields) => log.warn(msg, fields) });
    } catch (err) {
      await db.close().catch(() => undefined);
      throw err;
    }
  }

  // Development only: the sign-in page's hint and an easy-to-spot terminal box.
  const devDefault = env.auth.adminPassword === DEV_ADMIN_PASSWORD;
  const devSignIn = env.demo
    ? { adminEmail: DEMO_LOGIN.email, password: DEMO_LOGIN.password, demo: true }
    : env.production
      ? undefined
      : { adminEmail: env.auth.adminEmail, password: devDefault ? DEV_ADMIN_PASSWORD : null };
  if (devSignIn && !devSignIn.demo) {
    const lines = [
      'DEV ADMIN LOGIN (development only)',
      `email:     ${devSignIn.adminEmail}`,
      `password:  ${devSignIn.password ?? 'ADMIN_PASSWORD from apps/base-app/.env'}`,
    ];
    const width = Math.max(...lines.map((l) => l.length));
    const bar = '═'.repeat(width + 2);
    console.info(
      `\n╔${bar}╗\n${lines.map((l) => `║ ${l.padEnd(width)} ║`).join('\n')}\n╚${bar}╝\n`,
    );
  }

  const services = createServices({
    db,
    sessionTtlHours: env.auth.sessionTtlHours,
    storage: createLocalFileStorage(env.uploadsDir),
    llm: {
      defaultProvider: env.llm.defaultProvider,
      getClient: (provider, o) => createLlmClient(provider, env.llm, o),
    },
    mail: {
      transport: createMailTransport(env.mail, { log }),
      from: env.mail.from,
      appBaseUrl: env.appBaseUrl,
    },
    devMailLinks:
      !env.production &&
      !env.trustProxy &&
      env.publicHosts.length === 0 &&
      ['localhost', '127.0.0.1', '::1'].includes(env.apiHost) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(new URL(env.appBaseUrl).hostname),
    ...(opts.outputCheck ? { outputCheck: opts.outputCheck } : {}),
    jobs: { pollMs: env.jobs.pollMs, concurrency: env.jobs.concurrency, log },
    // agent access: the proxy-aware address its sign-in limits count by, the https hosts an
    // agent may send a person back to (none by default: only the person's own computer), the hosts
    // a client's metadata document may come from (empty: any https host) and the development
    // proof client (AGENT_DEV_CLIENT, refused in production by the env)
    agentAccess: {
      ip: clientIp,
      redirectHosts: env.agentRedirectHosts,
      clientHosts: env.agentClientHosts,
      devClient: env.agentDevClient,
    },
    log,
    // tracing and error alerts: the tracer exists whatever TRACING says (it feeds only an
    // in-memory ring); TRACING=log also writes each span as a debug line (services/error-alerts.ts)
    observe: {
      service: 'base-app',
      release: env.release,
      mode: env.tracing.mode,
      ratio: env.tracing.ratio,
      // the local proof (ERRORS_DEV_THROW, never in production) must see every kind of alert
      // within a minute, so the 4 hour repeat is a millisecond there
      ...(env.errorsDevThrow && isLoopbackHost(env.apiHost) ? { repeatMs: 1 } : {}),
    },
    // after-commit hooks and the realtime hub report here; neither ever fails a request
    onError: (err) => log.warn('after-commit or realtime hook failed', errorFields(err)),
  });
  if (env.mail.transport === 'log') {
    log.info(
      'mail: log transport. Emails are recorded, not sent: read them on the admin Mail page.',
    );
  }

  setTrustProxy(env.trustProxy);
  const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const dist = { client: join(appRoot, 'dist', 'client'), server: join(appRoot, 'dist', 'server') };
  if (ssr === 'dist' && !existsSync(join(dist.server, 'entry-server.js'))) {
    throw new Error(
      `The server render is not built (${dist.server}/entry-server.js is missing). Run \`npm run build\` first.`,
    );
  }
  const maintenance = createMaintenanceGate(services);
  const demoGate = createDemoGate(env.demo);
  const gate: typeof maintenance = async (request) => {
    await demoGate(request);
    await maintenance(request);
  };
  const routes = createRoutes(services, {
    cookieSecure: env.auth.cookieSecure,
    demo: env.demo,
    gate,
    log,
    devThrow: env.errorsDevThrow,
    ...(devSignIn ? { devSignIn } : {}),
  });
  const authenticate = async (cookie: string | undefined) => {
    try {
      return await services.auth.authenticate(sessionToken(cookie));
    } catch (err) {
      log.error('session lookup failed', errorFields(err));
      return null;
    }
  };

  // Development: Vite needs the HTTP server (its hot-reload socket shares the port), and the HTTP
  // server needs Vite's middleware, so the server is given a getter that is filled in below.
  let dev: ViteDev | undefined;
  const source: SsrSource | undefined =
    ssr === 'dist'
      ? distSource(dist)
      : ssr === 'dev'
        ? {
            load: (url) => {
              if (!dev) throw new Error('The development server is still starting.');
              return dev.source.load(url);
            },
            fixStacktrace: (error) => dev?.source.fixStacktrace?.(error),
          }
        : undefined;

  const server = createApiServer({
    settings: env,
    routes,
    gate,
    authenticate,
    log,
    // one server span per request and the capture of an unexpected failure; an incoming
    // `traceparent` header is ignored (an outside caller must not choose our trace id)
    ...(services.observe
      ? { observe: { ...services.observe, incomingTraceparent: 'ignore' as const } }
      : {}),
    // the sign-in endpoints and metadata documents are not under /api: the routes answer them,
    // never the static files or the app shell
    routedPrefixes: services.agentAccess.oauth.routedPrefixes,
    ...(opts.securityDefaults ? { securityDefaults: opts.securityDefaults } : {}),
    // production only: Vite's dev server asks for hundreds of module files a minute
    ...(env.production ? { shield: siteShield(env, log) } : {}),
    ...(ssr === 'dev' ? { middleware: () => dev?.middleware } : {}),
    ...(env.serveDist
      ? {
          serveStatic: createStaticHandler({
            root: dist.client,
            hsts: env.auth.cookieSecure,
            // pages are server-rendered: an unknown route is the SSR handler's, not index.html's
            spaFallback: ssr !== 'dist',
          }),
        }
      : {}),
    ...(source
      ? {
          ssr: createSsrHandler({
            source,
            api: { routes, settings: env, gate, authenticate },
            log,
            dev: ssr === 'dev',
            hsts: env.auth.cookieSecure,
            // the kit's cookie: mode.skin.backdrop.resolved (system mode; index.html sets light/dark)
            ...(env.defaultSkin === 'glass' ? { firstVisitTheme: 'system.glass.tide.dark' } : {}),
          }),
        }
      : {}),
  });
  if (ssr === 'dev') dev = await startViteDev(server, appRoot);
  // a host that sleeps when idle: the first page after a start does not wait for the render's code
  if (ssr === 'dist' && source) preloadAfterFirstReply(server, source);

  return { env, log, db, services, server, dev };
}

/* Bot and agent protection (the template's default; infra/http/shield.ts): scanners, attack tools and AI
   crawlers are turned away, every address has a request budget, and every response says this is
   a live production system the reader does not own. Nothing here is public for indexing. The
   health check is never limited. */
/* The public demo's llms.txt: what Glasswork UI is, in plain facts, so an AI can describe it
   honestly. Only the demo says this; an app made from the template says nothing about itself. */
const DEMO_SUMMARY =
  'The live demo of Glasswork UI, a source-available React component kit and full-stack app template by George Allan.';
const DEMO_NOTE = [
  '## About Glasswork UI',
  '',
  '- Two skins (a calm enterprise look and a liquid-glass look), each in light and dark. Every colour is a semantic role, and every component is checked against WCAG 2.2 AA in all four themes.',
  '- Components for real apps: shell and navigation, tables with sort and filter, forms, dialogs, toasts, charts with a table view, and an assistant interface with tool calls and approvals.',
  '- A data and AI reveal: cards are drawn in by a pen plotter or crystallise out of frost as data arrives.',
  '- `base-app`, the template: React + Vite rendered on the server, a Node API, SQLite, MySQL or Postgres, Anthropic and Gemini, sign-in, roles, an audit log, and an assistant that acts through the same actions as the pages.',
  '- This demo runs on made-up data and its shared login is read-only, for people to try it by hand.',
  '',
  '## Key links',
  '',
  '- [Source and docs on GitHub](https://github.com/George-595/glasswork-ui)',
  '- [Using the kit in an app](https://github.com/George-595/glasswork-ui/blob/main/docs/USING-THE-KIT.md)',
  '- [Licence: PolyForm Shield 1.0.0, source-available](https://github.com/George-595/glasswork-ui/blob/main/LICENSE.md)',
  "- [The author's portfolio](https://george595.dev/)",
].join('\n');

/** The agent-access paths: the MCP door, the OAuth endpoints and their well-known documents. */
/** Exact paths, never prefixes: a new route under /oauth/ is not exempt from the shield until
    it is named here. */
const AGENT_DOOR = new Set([
  '/api/mcp',
  '/oauth/authorize',
  '/oauth/token',
  '/oauth/revoke',
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/api/mcp',
]);

export function isAgentDoor(path: string): boolean {
  return AGENT_DOOR.has(path);
}

function siteShield(env: ServerEnv, log: Logger) {
  return createShield({
    owner: env.demo ? 'George Allan' : 'the owner of this site',
    site: new URL(env.appBaseUrl).host,
    contact: 'https://github.com/George-595/glasswork-ui',
    ...(env.demo ? { summary: DEMO_SUMMARY, agentNote: DEMO_NOTE } : {}),
    trustProxy: env.trustProxy,
    ...(env.originKey ? { originKey: env.originKey } : {}),
    originExempt: (path) => path === '/api/health',
    // Agent clients (Claude Code and other MCP clients) identify as AI agents and must reach the
    // MCP door and its OAuth documents; those carry their own sign-in and per-connection limits.
    isExempt: (path) => path === '/api/health' || isAgentDoor(path),
    onBlock: (e) => log.info('shield', e),
  });
}
