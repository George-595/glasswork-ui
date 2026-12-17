import type { AppRole } from '../register.ts';

/* The realtime hub: who is connected, and a way to tell them something.

   Two parts, so that going from one server process to several is a change in ONE place:

   - EventBus is the transport between processes. publish() puts an envelope on it, and every
     process delivers what it hears to ITS connected clients. createMemoryEventBus() is the one
     process implementation. A second process needs a bus that crosses processes (Postgres
     LISTEN/NOTIFY, payloads limited to 8000 bytes, so send ids and refetch; or Redis pub/sub)
     behind the same two methods. Nothing else changes.
   - RealtimeHub keeps the connections (by user, session and role) and does the fan-out.

   No replay. Event ids count up inside one process, but a client that reconnects is NOT sent what
   it missed: it refetches its state. Everything delivered here is a hint that something changed;
   the database has the facts.

   Audiences: one user (all tabs), one session (one device), every stream whose effective role is
   in a list, everyone. A per-stream filter, given by `filterFor(sessionId)` when the stream
   opens, can narrow what an already-matching stream receives; a filter that throws means that
   stream gets nothing for that event (it fails closed) and the error goes to `onError`.

   The hub knows nothing about HTTP. A connection is an EventSink, which the http entry's
   SseWriter satisfies as it is. */

export type Audience =
  | { readonly to: 'user'; readonly userId: string }
  | { readonly to: 'session'; readonly sessionId: string }
  | { readonly to: 'roles'; readonly roles: readonly string[] }
  /** Kept for envelopes from an older process: the same as `roles: ['admin']`. */
  | { readonly to: 'admins' }
  | { readonly to: 'all' };

export interface EventEnvelope {
  /** Counts up inside one process; informational (see "No replay"). */
  readonly id: number;
  readonly audience: Audience;
  readonly event: string;
  readonly data: unknown;
}

/** The transport between server processes. See the note at the top of this file. */
export interface EventBus {
  publish(envelope: EventEnvelope): void;
  /** Every envelope any process publishes, this one included. Returns the unsubscribe. */
  subscribe(handler: (envelope: EventEnvelope) => void): () => void;
}

export function createMemoryEventBus(): EventBus {
  const handlers = new Set<(envelope: EventEnvelope) => void>();
  return {
    publish(envelope) {
      for (const handler of handlers) handler(envelope);
    },
    subscribe(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
}

/** What a connection needs from a response stream. The http entry's SseWriter satisfies it. */
export interface EventSink {
  send(message: { event?: string; id?: string; data: unknown }): Promise<void>;
  close(): void;
  readonly closed: boolean;
  readonly signal: AbortSignal;
}

/** What a stream's filter is shown. Return false to skip the event for this stream. */
export interface StreamEvent {
  readonly event: string;
  readonly data: unknown;
  readonly audience: Audience;
}
export type StreamFilter = (message: StreamEvent) => boolean;

export interface ConnectionInfo {
  userId: string;
  /** The EFFECTIVE role: the lower role the session views as, else the real one. */
  role: AppRole;
  /** The lower role this session views as, if any. */
  actingRole?: AppRole | null;
  /** The sessions row this stream belongs to: ending the session ends the stream. */
  sessionId: string;
  /** Asked once in a while; false ends the stream (a session revoked, expired or suspended
      without anyone calling disconnectSession). */
  stillValid?: () => Promise<boolean>;
}

/** What the rest of the server may do with the hub. */
export interface RealtimeHub {
  /** To one user's open streams (all their tabs). */
  publish(userId: string, event: string, data?: unknown): void;
  /** To one session's open streams (one device), whoever the user is. */
  publishToSession(sessionId: string, event: string, data?: unknown): void;
  /** To every open stream whose effective role is one of `roles`. */
  publishToRoles(roles: readonly AppRole[], event: string, data?: unknown): void;
  /** To every open stream of every admin: `publishToRoles(['admin'])`. */
  publishToAdmins(event: string, data?: unknown): void;
  /** To everyone connected. */
  broadcast(event: string, data?: unknown): void;
  /** Registers a stream, sends it `ready`, and removes it when the client leaves. Returns a function that closes it. */
  connect(sink: EventSink, info: ConnectionInfo): () => void;
  /** Closes the streams of one session (sign-out, "sign out that device"). Returns how many. */
  disconnectSession(sessionId: string): number;
  /** Closes every stream of one user (suspension, password change). Returns how many. */
  disconnectUser(userId: string): number;
  /** A user's role changed: their open streams now count as that role (a stream whose session
      views as a lower role keeps counting as that lower one). */
  setRole(userId: string, role: AppRole): void;
  /** A session started or stopped viewing as a lower role: its streams count as `role` (the
      effective one) from now on. */
  setSessionRole(sessionId: string, role: AppRole, actingRole: AppRole | null): void;
  /** How many streams are open, in total or for one user. */
  count(userId?: string): number;
  /** Closes everything and stops the timers (shutdown, tests). */
  close(): void;
}

export interface RealtimeHubOptions {
  bus?: EventBus;
  /** The most streams one user may hold; opening another closes their oldest. Default 5. */
  maxConnectionsPerUser?: number;
  /** A stream with more than this many unsettled sends (a socket that is not draining) is closed as too slow; it resyncs on reconnect. A synchronous burst counts too, so keep it generous. Default 256. */
  maxPending?: number;
  /** How often `stillValid` is asked of every stream. Default 60 s; 0 never. */
  revalidateMs?: number;
  /** The role a stream counts as when its real role changes while it views as `acting`. Default:
      `acting` when there is one, else `real`. An app with ranked roles passes its own (never
      higher than `real`). */
  effectiveRole?: (real: AppRole, acting: AppRole | null) => AppRole;
  /** Asked once when a stream opens: the filter for that stream (by its session), or undefined
      for none. It sees each event that reached the stream by audience; false skips it. If this
      call or the filter throws, the stream gets no events (only `ready`). */
  filterFor?: (sessionId: string) => StreamFilter | undefined;
  /** Where hub problems go. */
  onError?: (err: unknown) => void;
}

interface Connection {
  readonly key: number;
  readonly sink: EventSink;
  readonly userId: string;
  readonly sessionId: string;
  readonly stillValid: (() => Promise<boolean>) | undefined;
  readonly filter: StreamFilter | undefined;
  /** The effective role. */
  role: AppRole;
  acting: AppRole | null;
  pending: number;
}

const index = (map: Map<string, Set<number>>, id: string, key: number): void => {
  const set = map.get(id) ?? new Set<number>();
  set.add(key);
  map.set(id, set);
};
const unindex = (map: Map<string, Set<number>>, id: string, key: number): void => {
  const set = map.get(id);
  set?.delete(key);
  if (set?.size === 0) map.delete(id);
};

const denyAll: StreamFilter = () => false;

export function createRealtimeHub(opts: RealtimeHubOptions = {}): RealtimeHub {
  const bus = opts.bus ?? createMemoryEventBus();
  const maxPerUser = opts.maxConnectionsPerUser ?? 5;
  const maxPending = opts.maxPending ?? 256;
  const revalidateMs = opts.revalidateMs ?? 60_000;
  const onError = opts.onError ?? (() => {});
  const effective = opts.effectiveRole ?? ((real, acting) => acting ?? real);

  const connections = new Map<number, Connection>();
  const byUser = new Map<string, Set<number>>();
  const bySession = new Map<string, Set<number>>();
  let nextKey = 0;
  let nextEventId = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function remove(conn: Connection): void {
    if (!connections.delete(conn.key)) return;
    unindex(byUser, conn.userId, conn.key);
    unindex(bySession, conn.sessionId, conn.key);
    if (connections.size === 0) stopTimer();
  }

  function dropConnection(conn: Connection): void {
    remove(conn);
    conn.sink.close();
  }

  function send(conn: Connection, message: { event: string; id?: string; data: unknown }): void {
    conn.pending += 1;
    let sent: Promise<void>;
    try {
      sent = Promise.resolve(conn.sink.send(message));
    } catch (err) {
      // a sink that throws synchronously drops this stream only, never the rest of the fan-out
      conn.pending -= 1;
      onError(err);
      dropConnection(conn);
      return;
    }
    sent.catch(onError).finally(() => {
      conn.pending -= 1;
    });
  }

  function allowed(conn: Connection, envelope: EventEnvelope): boolean {
    if (!conn.filter) return true;
    try {
      return (
        conn.filter({
          event: envelope.event,
          data: envelope.data,
          audience: envelope.audience,
        }) === true
      );
    } catch (err) {
      onError(err);
      return false;
    }
  }

  function deliver(conn: Connection, envelope: EventEnvelope): void {
    if (conn.sink.closed) {
      remove(conn);
      return;
    }
    if (!allowed(conn, envelope)) return;
    // A slow reader must not make us hold its events forever: cut it, it resyncs on reconnect.
    if (conn.pending >= maxPending) {
      dropConnection(conn);
      return;
    }
    send(conn, { event: envelope.event, id: String(envelope.id), data: envelope.data });
  }

  const deliverTo = (keys: Iterable<number> | undefined, envelope: EventEnvelope): void => {
    for (const key of keys ?? []) {
      const conn = connections.get(key);
      if (conn) deliver(conn, envelope);
    }
  };

  // Everything that is published, here or (with another bus) on another process, arrives here.
  const unsubscribe = bus.subscribe((envelope) => {
    const { audience } = envelope;
    if (audience.to === 'user') return deliverTo(byUser.get(audience.userId), envelope);
    if (audience.to === 'session') return deliverTo(bySession.get(audience.sessionId), envelope);
    for (const conn of connections.values()) {
      if (
        audience.to === 'all' ||
        (audience.to === 'admins' && conn.role === 'admin') ||
        (audience.to === 'roles' && audience.roles.includes(conn.role))
      ) {
        deliver(conn, envelope);
      }
    }
  });
  let closed = false;

  const publish = (audience: Audience, event: string, data: unknown): void => {
    nextEventId += 1;
    try {
      bus.publish({ id: nextEventId, audience, event, data });
    } catch (err) {
      onError(err);
    }
  };

  function startTimer(): void {
    if (timer || revalidateMs <= 0) return;
    timer = setInterval(() => {
      for (const conn of connections.values()) {
        if (!conn.stillValid) continue;
        conn.stillValid().then(
          (ok) => {
            if (!ok) dropConnection(conn);
          },
          // A database blip must not sign everyone out: keep the stream, ask again next round.
          onError,
        );
      }
    }, revalidateMs);
    timer.unref();
  }
  function stopTimer(): void {
    clearInterval(timer);
    timer = undefined;
  }

  const closeAll = (keys: Iterable<number> | undefined): number => {
    let n = 0;
    for (const key of keys ?? []) {
      const conn = connections.get(key);
      if (!conn) continue;
      dropConnection(conn);
      n += 1;
    }
    return n;
  };

  function filterOf(sessionId: string): StreamFilter | undefined {
    if (!opts.filterFor) return undefined;
    try {
      return opts.filterFor(sessionId);
    } catch (err) {
      onError(err);
      return denyAll;
    }
  }

  return {
    publish: (userId, event, data = {}) => publish({ to: 'user', userId }, event, data),
    publishToSession: (sessionId, event, data = {}) =>
      publish({ to: 'session', sessionId }, event, data),
    publishToRoles: (roles, event, data = {}) =>
      publish({ to: 'roles', roles: [...roles] }, event, data),
    publishToAdmins: (event, data = {}) => publish({ to: 'admins' }, event, data),
    broadcast: (event, data = {}) => publish({ to: 'all' }, event, data),

    connect(sink, info) {
      const refuse = (): boolean => {
        if (sink.signal.aborted) return true;
        if (!closed) return false;
        sink.close();
        return true;
      };
      if (refuse()) return () => undefined;
      const filter = filterOf(info.sessionId);
      if (refuse()) return () => undefined;
      // At the limit, the oldest stream (the lowest key) makes room.
      const mine = byUser.get(info.userId);
      while (mine && mine.size >= maxPerUser) {
        const oldest = mine.values().next().value;
        const conn = oldest === undefined ? undefined : connections.get(oldest);
        if (!conn) break;
        dropConnection(conn);
      }
      if (refuse()) return () => undefined;
      nextKey += 1;
      const conn: Connection = {
        key: nextKey,
        sink,
        userId: info.userId,
        sessionId: info.sessionId,
        stillValid: info.stillValid,
        filter,
        role: info.role,
        acting: info.actingRole ?? null,
        pending: 0,
      };
      connections.set(conn.key, conn);
      index(byUser, conn.userId, conn.key);
      index(bySession, conn.sessionId, conn.key);
      startTimer();

      const leave = (): void => remove(conn);
      sink.signal.addEventListener('abort', leave, { once: true });

      // The first event tells the client it is connected (and when, by the server's clock).
      send(conn, { event: 'ready', data: { time: new Date().toISOString() } });
      return () => dropConnection(conn);
    },

    disconnectSession: (sessionId) => closeAll(bySession.get(sessionId)),
    disconnectUser: (userId) => closeAll(byUser.get(userId)),
    setRole(userId, role) {
      for (const key of byUser.get(userId) ?? []) {
        const conn = connections.get(key);
        if (conn) conn.role = effective(role, conn.acting);
      }
    },
    setSessionRole(sessionId, role, actingRole) {
      for (const key of bySession.get(sessionId) ?? []) {
        const conn = connections.get(key);
        if (conn) {
          conn.role = role;
          conn.acting = actingRole;
        }
      }
    },
    count: (userId) => (userId === undefined ? connections.size : (byUser.get(userId)?.size ?? 0)),
    close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      closeAll([...connections.keys()]);
      stopTimer();
    },
  };
}
