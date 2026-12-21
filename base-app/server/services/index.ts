import { hashPassword, verifyPassword } from '@apps/server/auth';
import type { DbClient } from '@apps/server/db';
import { tracedDb, withAfterCommit } from '@apps/server/db';
import type { CapturedError } from '@apps/server/errors';
import { registerHousekeeping } from '@apps/server/jobs';
import { databaseRateStore, type RateStore } from '@apps/server/limits';
import { createLlmService } from '@apps/server/llm';
import { type Logger, silentLogger } from '@apps/server/log';
import type { MailTransport } from '@apps/server/mail';
import { createLogTransport } from '@apps/server/mail';
import type { FileStorage } from '@apps/server/storage';
import type { Tracer } from '@apps/server/trace';
import type { LlmClient, LlmProvider } from '../infra/llm/types.ts';
import { createAccountService } from './account.ts';
import { accountActions } from './actions/account.ts';
import { agentAccessActions } from './actions/agent-access.ts';
import { createActions } from './actions/catalog.ts';
import { conversationActions } from './actions/conversations.ts';
import { dataActions } from './actions/data.ts';
import { assistantRegistry, createActionRegistry, ROLE_RANK } from './actions/define.ts';
import { errorActions } from './actions/errors.ts';
import { fileActions } from './actions/files.ts';
import { notificationActions } from './actions/notifications.ts';
import { platformActions } from './actions/platform.ts';
import { userActions } from './actions/users.ts';
import { createAgentService } from './agent.ts';
import { type AgentAccessOptions, createAgentAccess } from './agent-access.ts';
import { createAuthService } from './auth.ts';
import { type CredentialsDeps, createCredentialsService } from './credentials.ts';
import { createDataService } from './data.ts';
import {
  createErrorAlerts,
  createTracing,
  type ErrorAlerts,
  type ObserveOptions,
} from './error-alerts.ts';
import { createEventsService, createRealtimeHub, type EventBus } from './events.ts';
import { createFilesService } from './files.ts';
import { createJobsService, type JobsOptions } from './jobs.ts';
import { createNotificationsService } from './notifications.ts';
import { createOutbox } from './outbox.ts';
import type { Notifier, Outbox, StreamDisconnector } from './platform-deps.ts';
import { createSettingsService, type Publish } from './settings.ts';
import { createTokenService } from './tokens.ts';
import { createViewsService } from './views.ts';

export { LlmError, type LlmMessage, type LlmProvider } from '../infra/llm/types.ts';
export { ServiceError, type ServiceErrorKind } from './errors.ts';
export type { RealtimeHub } from './events.ts';
export { AVATAR_MAX_BYTES, IMAGE_TYPES } from './files.ts';
export type { EmailMessage, EmailTemplate } from './outbox.ts';
export type { Notifier, Outbox, StreamDisconnector } from './platform-deps.ts';
export { type SeedReport, seedIfEmpty } from './seed.ts';
export type { Publish } from './settings.ts';
export { hashPassword, verifyPassword };

/* Every service over one database and one LLM factory. main.ts builds this
   once; the routes close over it.

   The database is wrapped once here so every service's db.transaction() supports
   afterCommit(tx, hook) (infra/db/after-commit.ts). The platform services are built first and
   handed to the ones that use them: the outbox (mail, queued as a job in the caller's
   transaction), the notifier (in-app notifications, pushed after commit) and the realtime hub
   (live events; a service that ends a session closes its streams through it). `wrap` lets a
   test observe or replace those three collaborators without rebuilding the graph. */
export function createServices(deps: {
  db: DbClient;
  sessionTtlHours: number;
  llm: {
    defaultProvider: LlmProvider;
    /** `tracer` is given when the app traces: pass it on, so each call makes a `chat` span. */
    getClient: (provider: LlmProvider, opts?: { tracer?: Tracer }) => LlmClient;
  };
  /** Where uploaded bytes go (the local disk in main.ts). */
  storage: FileStorage;
  /** Email: the transport, the From header and the base URL links are built on. Without it
      (tests) mail goes to a log transport that writes nothing. */
  mail?: { transport: MailTransport; from: string; appBaseUrl: string };
  devMailLinks?: boolean;
  /** Overrides where settings events go; by default they ride the realtime hub. */
  publish?: Publish;
  /** Job runner knobs (poll interval, concurrency, lease...) and the clock. */
  jobs?: JobsOptions;
  log?: Logger;
  /** Where sign-in, token and password limits are counted. By default the database, so every
      instance of a serverless host shares one budget and a limit that cannot be counted refuses
      (sign-in fails closed). Tests may pass `memoryRateStore`. */
  rateStore?: RateStore;
  /** Tests: observe or replace the outbox, the notifier and the stream disconnector. */
  wrap?: {
    outbox?: (real: Outbox) => Outbox;
    notifier?: (real: Notifier) => Notifier;
    streams?: (real: StreamDisconnector) => StreamDisconnector;
  };
  /** The transport between server processes; the in-memory bus when omitted. */
  eventBus?: EventBus;
  /** Where hub and after-commit hook failures go. */
  onError?: (err: unknown) => void;
  /** Streams per user and how often open streams re-check their session (tests turn these down). */
  realtime?: { maxConnectionsPerUser?: number; revalidateMs?: number };
  /** Agent access (services/agent-access.ts): the app's proxy-aware client address, the https hosts
      a client may return to, the hosts its metadata document may come from, the development proof
      client, and, in tests, plain-http client ids served locally. */
  agentAccess?: Pick<
    AgentAccessOptions,
    | 'ip'
    | 'redirectHosts'
    | 'clientHosts'
    | 'devClient'
    | 'allowHttpClientIds'
    | 'fetchDoc'
    | 'callsPerMinute'
    | 'now'
  >;
  /** Compares each action's web result with its declared `output` (docs/CONTRACT.md 1c): 'throw'
      in tests, 'log' in development, 'off' (the default) in production. The MCP door always
      checks. */
  outputCheck?: 'off' | 'log' | 'throw';
  /** Tracing and error alerts (services/error-alerts.ts). Absent (every test that does not ask):
      no span, no capture, nothing extra on any path. The app (app.ts) always passes it. */
  observe?: ObserveOptions;
  /** Tests only: the forgot-password floor and the credential rate limits. */
  credentialTuning?: Pick<CredentialsDeps, 'forgotMinMs' | 'limits' | 'sleep'>;
}) {
  const log = deps.log ?? silentLogger;
  const onError = deps.onError ?? (() => {});
  /* Spans around queries come first, hooks over them (docs: db/README.md "Tracing and after-commit
     hooks"): the other order would run every after-commit hook before its commit. */
  const tracing = deps.observe ? createTracing({ ...deps.observe, log }) : undefined;
  const db = withAfterCommit(tracing ? tracedDb(deps.db, tracing.tracer) : deps.db, onError);
  const mail = deps.mail ?? {
    transport: createLogTransport(silentLogger),
    from: 'Base app <no-reply@localhost>',
    appBaseUrl: 'http://localhost:5173',
  };
  const appBaseUrl = mail.appBaseUrl;
  const now = deps.jobs?.now ? { now: deps.jobs.now } : {};

  const realtime = createRealtimeHub({
    ...(deps.eventBus ? { bus: deps.eventBus } : {}),
    ...deps.realtime,
    onError,
  });
  const publish: Publish =
    deps.publish ??
    ((target, event, data) =>
      target === '*' ? realtime.broadcast(event, data) : realtime.publish(target, event, data));

  const settings = createSettingsService(db, { publish, ...now });
  // the error store needs the jobs service (to queue delivery) and the jobs service reports to the
  // store, so the jobs reach it through a closure that is only called when a job fails
  let errorAlerts: ErrorAlerts | undefined;
  const jobs = createJobsService(db, {
    log,
    ...deps.jobs,
    ...(tracing
      ? {
          tracer: tracing.tracer,
          recent: tracing.recent,
          errors: { capture: (e: CapturedError) => errorAlerts?.store.capture(e) },
        }
      : {}),
  });
  const rateStore = deps.rateStore ?? databaseRateStore({ db, log, ...now });
  registerHousekeeping(jobs, db, {
    log,
    ...now,
    sweeps: [{ name: 'rate_limit_hits', run: (at) => rateStore.sweep(at) }],
  });
  // the registry holds agent access's own actions, and agent access reads the registry (to know
  // which writes may be allowed), so it is reached through a closure that runs after both exist
  let actions: ReturnType<typeof createActionRegistry>;
  const agentAccess = createAgentAccess({
    db,
    settings,
    jobs,
    appBaseUrl,
    registry: () => actions,
    rankOf: (role) => ROLE_RANK[role] ?? -1,
    onError,
    ...deps.agentAccess,
  });
  const realOutbox = createOutbox(db, {
    jobs,
    transport: mail.transport,
    from: mail.from,
    appBaseUrl,
    ...(deps.devMailLinks ? { devMailLinks: true } : {}),
    workspaceName: (tx) => settings.workspaceName(tx),
    ...now,
  });
  const outbox = deps.wrap?.outbox?.(realOutbox) ?? realOutbox;
  const notifications = createNotificationsService(db, { publisher: realtime, outbox, appBaseUrl });
  const notifier = deps.wrap?.notifier?.(notifications) ?? notifications;
  const streams = deps.wrap?.streams?.(realtime) ?? realtime;
  /* The error store and its tables always exist (the Errors actions read them); only what feeds
     it (the hooks of the HTTP server, jobs, the MCP door and the assistant) waits for `observe`. */
  const alerts = createErrorAlerts({
    db,
    log,
    jobs,
    settings,
    notifications,
    release: deps.observe?.release ?? null,
    app: deps.observe?.service ?? 'base-app',
    repeatMs: deps.observe?.repeatMs,
    ...now,
  });
  errorAlerts = alerts;

  const tokens = createTokenService();
  const auth = createAuthService(db, {
    sessionTtlHours: deps.sessionTtlHours,
    rateStore,
    notifier,
    onViewAs: (sessionId, role, actingRole) => realtime.setSessionRole(sessionId, role, actingRole),
  });
  const data = createDataService(db, {
    notifier,
    realtime,
    tokens,
    appBaseUrl,
    outbox,
    streams,
    agents: agentAccess.revoker,
  });
  const views = createViewsService(db, {
    data,
    publish: (userId, event, payload) => realtime.publish(userId, event, payload),
    ...now,
  });
  const llm = createLlmService(
    tracing
      ? {
          defaultProvider: deps.llm.defaultProvider,
          getClient: (provider) => deps.llm.getClient(provider, { tracer: tracing.tracer }),
        }
      : deps.llm,
  );
  const credentials = createCredentialsService({
    db,
    tokens,
    startSession: auth.startSession,
    rateStore,
    appBaseUrl,
    outbox,
    notifier,
    streams,
    agents: agentAccess.revoker,
    ...deps.credentialTuning,
  });
  const account = createAccountService({
    db,
    rateStore,
    outbox,
    notifier,
    streams,
    agents: agentAccess.revoker,
  });
  const files = createFilesService(db, { storage: deps.storage });

  /* The action registry: everything a person can do, defined once (docs/AGENT-ACCESS.md). The
     agent service needs the registry to offer the assistant its tools, and the conversation
     actions need the agent service, so they reach it through a closure that is only called
     when an action runs. */
  let agent: ReturnType<typeof createAgentService>;
  actions = createActionRegistry(
    [
      ...createActions({ data, views }),
      ...dataActions({ data, views }),
      ...userActions({ data }),
      ...notificationActions({ notifications }),
      ...platformActions({ settings, outbox: realOutbox, jobs }),
      ...accountActions({ account, files }),
      ...fileActions({ files }),
      ...conversationActions({ agent: () => agent }),
      ...agentAccessActions({ access: agentAccess }),
      ...errorActions({ errors: alerts.store }),
    ],
    {
      ...(deps.outputCheck ? { outputCheck: deps.outputCheck } : {}),
      onOutputMismatch: (action, error) =>
        log.warn('action result does not match its output schema', { action, error }),
    },
  );
  agent = createAgentService({
    db,
    llm,
    actions: assistantRegistry(actions),
    ...(tracing ? { observe: { tracer: tracing.tracer, errors: alerts.store } } : {}),
  });
  return {
    auth,
    data,
    views,
    actions,
    llm,
    agent,
    credentials,
    account,
    files,
    settings,
    jobs,
    outbox: realOutbox,
    notifications,
    realtime,
    agentAccess,
    /** What the HTTP server, the MCP door and the LLM client hook into; undefined without
        `observe`. `errors` is the store, `recent` the ring of spans kept beside a failed trace. */
    observe: tracing
      ? { tracer: tracing.tracer, recent: tracing.recent, errors: alerts.store }
      : undefined,
    /** The error groups (the Errors actions read them). */
    errors: alerts.store,
    /** Shutdown, in this order and each bounded: queued captures, then buffered spans. Never
        throws; call it before `db.close()`. */
    async flushObservability(timeoutMs = 2000): Promise<void> {
      await alerts.drain(timeoutMs).catch(() => undefined);
      await tracing?.tracer.flush(timeoutMs).catch(() => undefined);
    },
    events: createEventsService(db, {
      hub: realtime,
      authenticate: (token) => auth.authenticate(token),
    }),
  };
}
export type Services = ReturnType<typeof createServices>;
