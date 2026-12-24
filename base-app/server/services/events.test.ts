import { afterEach, describe, expect, it } from 'vitest';
import { createRealtimeHub, type EventSink } from './events.ts';

/* The hub itself is tested where it lives (packages/server/src/realtime/hub.test.ts). Here: the
   app's own part, the role ranking a viewing-as stream is held to. */

/* A fake response stream: records what it was sent, and closes like openSse's writer does. */
function fakeSink() {
  const abort = new AbortController();
  const sent: { event?: string; id?: string; data: unknown }[] = [];
  const sink: EventSink & { sent: typeof sent } = {
    sent,
    send(message) {
      sent.push(message);
      return Promise.resolve();
    },
    close() {
      abort.abort();
    },
    get closed() {
      return abort.signal.aborted;
    },
    signal: abort.signal,
  };
  return sink;
}

const names = (s: ReturnType<typeof fakeSink>) => s.sent.map((m) => m.event);
const info = (userId: string, sessionId: string, role: 'admin' | 'viewer') => ({
  userId,
  sessionId,
  role,
});

let hub: ReturnType<typeof createRealtimeHub> | undefined;
afterEach(() => {
  hub?.close();
  hub = undefined;
});

describe('RealtimeHub', () => {
  it('a session viewing as a lower role gets no admin-only events, and a role change keeps it there', () => {
    hub = createRealtimeHub();
    const real = fakeSink();
    const viewing = fakeSink();
    hub.connect(real, info('ada', 's-real', 'admin'));
    hub.connect(viewing, info('ada', 's-view', 'admin'));
    hub.setSessionRole('s-view', 'viewer', 'viewer');
    hub.publishToAdmins('audit', {});
    expect(names(real)).toEqual(['ready', 'audit']);
    expect(names(viewing)).toEqual(['ready']);
    // someone changes Ada's real role (admin to admin here, then back): the viewing stream stays lower
    hub.setRole('ada', 'admin');
    hub.publishToAdmins('again', {});
    expect(names(viewing)).toEqual(['ready']);
    // switching back restores the real role
    hub.setSessionRole('s-view', 'admin', null);
    hub.publishToAdmins('back', {});
    expect(names(viewing)).toEqual(['ready', 'back']);
    // a stream that opens while a session is viewing as starts at that role
    const later = fakeSink();
    hub.connect(later, { ...info('ada', 's-later', 'viewer'), actingRole: 'viewer' });
    hub.publishToAdmins('last', {});
    expect(names(later)).toEqual(['ready']);
  });
});
