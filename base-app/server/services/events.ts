import type { DbClient } from '@glassyard/server/db';
import {
  createEventsService as createPackageEventsService,
  createRealtimeHub as createPackageRealtimeHub,
  type EventsServiceDeps,
  type RealtimeHubOptions,
} from '@glassyard/server/realtime';
import { effectiveRole } from '../../lib/roles.ts';
import type { Role, SessionUser } from '../../shared/api.ts';

/* The realtime hub, the event bus and the stream service live in `@glassyard/server/realtime`
   (docs/SERVER-PLATFORM.md J3). This file keeps the template's names and signatures: it gives the
   hub this app's role ranking, and types the stream's user as the app's SessionUser. */
export type {
  Audience,
  ConnectionInfo,
  EventBus,
  EventEnvelope,
  EventSink,
  RealtimeHub,
  StreamEvent,
  StreamFilter,
} from '@glassyard/server/realtime';
export { createMemoryEventBus } from '@glassyard/server/realtime';

export function createRealtimeHub(opts: RealtimeHubOptions = {}) {
  return createPackageRealtimeHub({
    effectiveRole: (real, acting) => effectiveRole(real as Role, acting),
    ...opts,
  });
}

export type { EventsServiceDeps };

export function createEventsService(
  db: DbClient,
  deps: EventsServiceDeps & {
    authenticate: (token: string | undefined) => Promise<SessionUser | null>;
  },
) {
  return createPackageEventsService(db, deps);
}
export type EventsService = ReturnType<typeof createEventsService>;
