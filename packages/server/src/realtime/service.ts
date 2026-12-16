import { createHash } from 'node:crypto';
import type { DbClient } from '../db/index.ts';
import { createPlatformRepositories } from '../platform/index.ts';
import type { AppRole } from '../register.ts';
import type { EventSink, RealtimeHub } from './hub.ts';

/* The service the stream route uses: finds which session a token belongs to, and wires the
   stream to the hub with a way to re-check that the session still lives. */
export interface EventsServiceDeps {
  hub: RealtimeHub;
  /** The auth service's authenticate(): null once the session is revoked, expired or suspended. */
  authenticate: (token: string | undefined) => Promise<unknown | null>;
}

/** The part of a signed-in user the stream needs. */
export interface StreamUser {
  id: string;
  /** The EFFECTIVE role (the one the session views as, else the real one). */
  role: AppRole;
  actingRole?: AppRole | null;
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export function createEventsService(db: DbClient, deps: EventsServiceDeps) {
  const sessions = createPlatformRepositories(db).sessions;
  return {
    /** Registers an open stream for a signed-in user. A token that is not one of the user's sessions closes it. */
    async attach(args: { token: string; user: StreamUser; sink: EventSink }): Promise<void> {
      const { token, user, sink } = args;
      const session = await sessions.find(hashToken(token));
      if (!session || session.userId !== user.id) {
        sink.close();
        return;
      }
      deps.hub.connect(sink, {
        userId: user.id,
        role: user.role,
        actingRole: user.actingRole ?? null,
        sessionId: session.id,
        stillValid: async () => (await deps.authenticate(token)) !== null,
      });
    },
  };
}
export type EventsService = ReturnType<typeof createEventsService>;
