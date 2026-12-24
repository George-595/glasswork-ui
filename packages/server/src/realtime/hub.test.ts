import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMemoryEventBus,
  createRealtimeHub,
  type EventEnvelope,
  type EventSink,
  type RealtimeHub,
} from './index.ts';

/* A fake response stream: records what it was sent, and closes like the http entry's writer. */
function fakeSink(opts: { slow?: boolean } = {}) {
  const abort = new AbortController();
  const sent: { event?: string; id?: string; data: unknown }[] = [];
  const sink: EventSink & { sent: typeof sent; leave(): void } = {
    sent,
    send(message) {
      sent.push(message);
      return opts.slow ? new Promise<void>(() => {}) : Promise.resolve();
    },
    close() {
      abort.abort();
    },
    get closed() {
      return abort.signal.aborted;
    },
    signal: abort.signal,
    leave() {
      abort.abort();
    },
  };
  return sink;
}
const names = (s: ReturnType<typeof fakeSink>) => s.sent.map((m) => m.event);
const info = (userId: string, sessionId = `s-${userId}`, role = 'viewer') => ({
  userId,
  sessionId,
  role,
});

let hub: RealtimeHub | undefined;
afterEach(() => {
  hub?.close();
  hub = undefined;
  vi.useRealTimers();
});

describe('audiences', () => {
  it('does not send ready or evict a stream for an already-aborted connection', () => {
    hub = createRealtimeHub({ maxConnectionsPerUser: 1 });
    const active = fakeSink();
    const aborted = fakeSink();
    hub.connect(active, info('ann'));
    aborted.leave();
    hub.connect(aborted, info('ann'));

    expect(aborted.sent).toEqual([]);
    expect(active.closed).toBe(false);
    expect(hub.count()).toBe(1);
  });

  it('releases its subscription exactly once when closed', () => {
    const bus = createMemoryEventBus();
    const subscribe = bus.subscribe;
    const unsubscribe = vi.fn<() => void>();
    bus.subscribe = (handler) => {
      const off = subscribe(handler);
      return () => {
        off();
        unsubscribe();
      };
    };
    hub = createRealtimeHub({ bus });
    hub.close();
    hub.close();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    const late = fakeSink();
    hub.connect(late, info('ann'));
    expect(late.closed).toBe(true);
    expect(late.sent).toEqual([]);
  });

  it('a sink that throws drops that stream only; the others still get the event', () => {
    const errors: unknown[] = [];
    hub = createRealtimeHub({ onError: (e) => void errors.push(e) });
    const broken = fakeSink();
    const ok = fakeSink();
    broken.send = (m) => {
      if (m.event !== 'ready') throw new Error('socket gone');
      return Promise.resolve();
    };
    hub.connect(broken, info('ann', 's1'));
    hub.connect(ok, info('ann', 's2'));
    hub.publish('ann', 'x', 1);
    expect(names(ok)).toEqual(['ready', 'x']);
    expect(broken.closed).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it('sends ready first, then a user their events (all tabs) with rising ids, nobody else', () => {
    hub = createRealtimeHub();
    const tab1 = fakeSink();
    const tab2 = fakeSink();
    const other = fakeSink();
    hub.connect(tab1, info('ann', 's1'));
    hub.connect(tab2, info('ann', 's2'));
    hub.connect(other, info('bob'));
    hub.publish('ann', 'x', 1);
    hub.publish('ann', 'x', 2);
    expect(names(tab1)).toEqual(['ready', 'x', 'x']);
    expect(names(tab2)).toEqual(['ready', 'x', 'x']);
    expect(names(other)).toEqual(['ready']);
    expect(Number(tab1.sent[2]?.id)).toBeGreaterThan(Number(tab1.sent[1]?.id));
  });

  it('publishToSession reaches that session only, not the same user on another device', () => {
    hub = createRealtimeHub();
    const phone = fakeSink();
    const laptop = fakeSink();
    const other = fakeSink();
    hub.connect(phone, info('ann', 'phone'));
    hub.connect(laptop, info('ann', 'laptop'));
    hub.connect(other, info('bob', 'bob-s'));
    hub.publishToSession('phone', 'only-phone', { n: 1 });
    expect(names(phone)).toEqual(['ready', 'only-phone']);
    expect(phone.sent[1]?.data).toEqual({ n: 1 });
    expect(names(laptop)).toEqual(['ready']);
    expect(names(other)).toEqual(['ready']);
    hub.publishToSession('nobody', 'lost');
    expect(names(phone)).toEqual(['ready', 'only-phone']);
  });

  it('publishToRoles reaches any listed role and follows role changes', () => {
    hub = createRealtimeHub();
    const admin = fakeSink();
    const editor = fakeSink();
    const viewer = fakeSink();
    hub.connect(admin, info('ada', 'sa', 'admin'));
    hub.connect(editor, info('ed', 'se', 'editor'));
    hub.connect(viewer, info('vic', 'sv', 'viewer'));
    hub.publishToRoles(['admin', 'editor'], 'editors');
    expect(names(admin)).toEqual(['ready', 'editors']);
    expect(names(editor)).toEqual(['ready', 'editors']);
    expect(names(viewer)).toEqual(['ready']);
    hub.publishToRoles([], 'nobody');
    expect(names(viewer)).toEqual(['ready']);

    hub.setRole('vic', 'editor');
    hub.publishToRoles(['editor'], 'again');
    expect(names(viewer)).toEqual(['ready', 'again']);
    // and a demoted user stops getting what the old role was sent
    hub.setRole('ada', 'viewer');
    hub.publishToRoles(['admin'], 'secret');
    expect(names(admin)).toEqual(['ready', 'editors']);
  });

  it('publishToAdmins and broadcast; a stream viewing as a lower role gets no admin events', () => {
    hub = createRealtimeHub({ effectiveRole: (real, acting) => acting ?? real });
    const real = fakeSink();
    const viewing = fakeSink();
    hub.connect(real, info('ada', 's-real', 'admin'));
    hub.connect(viewing, info('ada', 's-view', 'admin'));
    hub.setSessionRole('s-view', 'viewer', 'viewer');
    hub.publishToAdmins('audit');
    hub.broadcast('maintenance', { on: true });
    expect(names(real)).toEqual(['ready', 'audit', 'maintenance']);
    expect(names(viewing)).toEqual(['ready', 'maintenance']);
    // a role change keeps the viewing stream lower
    hub.setRole('ada', 'admin');
    hub.publishToAdmins('again');
    expect(names(viewing)).toEqual(['ready', 'maintenance']);
    hub.setSessionRole('s-view', 'admin', null);
    hub.publishToAdmins('back');
    expect(names(viewing)).toEqual(['ready', 'maintenance', 'back']);
  });

  it('still delivers an older process\'s "admins" envelope to admins', () => {
    const bus = createMemoryEventBus();
    hub = createRealtimeHub({ bus });
    const admin = fakeSink();
    const viewer = fakeSink();
    hub.connect(admin, info('ada', 'sa', 'admin'));
    hub.connect(viewer, info('vic'));
    bus.publish({ id: 1, audience: { to: 'admins' }, event: 'old', data: 1 });
    expect(names(admin)).toEqual(['ready', 'old']);
    expect(names(viewer)).toEqual(['ready']);
  });
});

describe('filterFor', () => {
  it('is asked once per stream with its session, and narrows what that stream receives', () => {
    const asked: string[] = [];
    hub = createRealtimeHub({
      filterFor: (sessionId) => {
        asked.push(sessionId);
        return sessionId === 'picky' ? ({ event }) => event !== 'noisy' : undefined;
      },
    });
    const picky = fakeSink();
    const plain = fakeSink();
    hub.connect(picky, info('ann', 'picky'));
    hub.connect(plain, info('bob', 'plain'));
    hub.broadcast('noisy');
    hub.broadcast('quiet');
    hub.broadcast('noisy');
    expect(asked).toEqual(['picky', 'plain']);
    expect(names(picky)).toEqual(['ready', 'quiet']);
    expect(names(plain)).toEqual(['ready', 'noisy', 'quiet', 'noisy']);
  });

  it('sees the event, its data and its audience', () => {
    const seen: unknown[] = [];
    hub = createRealtimeHub({
      filterFor: () => (m) => {
        seen.push(m);
        return true;
      },
    });
    hub.connect(fakeSink(), info('ann'));
    hub.publish('ann', 'x', { a: 1 });
    expect(seen).toEqual([{ event: 'x', data: { a: 1 }, audience: { to: 'user', userId: 'ann' } }]);
  });

  it('a filter that throws gives that stream nothing, others are unaffected, and the error is reported', () => {
    const errors: unknown[] = [];
    hub = createRealtimeHub({
      onError: (e) => errors.push(e),
      filterFor: (sessionId) =>
        sessionId === 'bad'
          ? () => {
              throw new Error('boom');
            }
          : undefined,
    });
    const bad = fakeSink();
    const good = fakeSink();
    hub.connect(bad, info('ann', 'bad'));
    hub.connect(good, info('bob', 'good'));
    hub.broadcast('x');
    hub.broadcast('y');
    expect(names(bad)).toEqual(['ready']);
    expect(bad.closed).toBe(false);
    expect(names(good)).toEqual(['ready', 'x', 'y']);
    expect(errors).toHaveLength(2);
  });

  it('filterFor itself throwing leaves that stream with only ready', () => {
    const errors: unknown[] = [];
    hub = createRealtimeHub({
      onError: (e) => errors.push(e),
      filterFor: () => {
        throw new Error('lookup failed');
      },
    });
    const s = fakeSink();
    hub.connect(s, info('ann'));
    hub.publish('ann', 'x');
    hub.broadcast('y');
    expect(names(s)).toEqual(['ready']);
    expect(errors).toHaveLength(1);
  });

  it('a filter returning a non-true value skips the event', () => {
    hub = createRealtimeHub({ filterFor: () => (() => undefined) as never });
    const s = fakeSink();
    hub.connect(s, info('ann'));
    hub.broadcast('x');
    expect(names(s)).toEqual(['ready']);
  });
});

describe('connections', () => {
  it('removes a stream when the client leaves, and sends it nothing more', () => {
    hub = createRealtimeHub();
    const a = fakeSink();
    hub.connect(a, info('ann'));
    a.leave();
    expect(hub.count()).toBe(0);
    hub.publish('ann', 'x');
    expect(names(a)).toEqual(['ready']);
  });

  it('closes the oldest stream beyond the per-user limit', () => {
    hub = createRealtimeHub({ maxConnectionsPerUser: 2 });
    const [one, two, three] = [fakeSink(), fakeSink(), fakeSink()];
    hub.connect(one, info('ann', 's1'));
    hub.connect(two, info('ann', 's2'));
    hub.connect(three, info('ann', 's3'));
    expect(one.closed).toBe(true);
    expect(two.closed || three.closed).toBe(false);
    // the limit is per user: another user's stream closes none of these
    hub.connect(fakeSink(), info('bob'));
    expect(hub.count('ann')).toBe(2);
    expect(hub.count()).toBe(3);
  });

  it('disconnectSession and disconnectUser close the right streams and count them', () => {
    hub = createRealtimeHub();
    const a1 = fakeSink();
    const a1b = fakeSink();
    const a2 = fakeSink();
    const b = fakeSink();
    hub.connect(a1, info('ann', 's1'));
    hub.connect(a1b, info('ann', 's1'));
    hub.connect(a2, info('ann', 's2'));
    hub.connect(b, info('bob'));
    expect(hub.disconnectSession('s1')).toBe(2);
    expect([a1.closed, a1b.closed, a2.closed]).toEqual([true, true, false]);
    expect(hub.disconnectUser('ann')).toBe(1);
    expect(a2.closed).toBe(true);
    expect(b.closed).toBe(false);
    expect(hub.disconnectUser('nobody')).toBe(0);
  });

  it('closes a stream that is not draining, which resyncs on reconnect, and keeps one that is', async () => {
    hub = createRealtimeHub({ maxPending: 3 });
    const slow = fakeSink({ slow: true });
    const fast = fakeSink();
    hub.connect(slow, info('ann', 's1'));
    hub.connect(fast, info('ann', 's2'));
    for (let i = 0; i < 6; i += 1) {
      hub.publish('ann', 'x');
      await Promise.resolve(); // a healthy sink's send has settled by now
    }
    expect(slow.closed).toBe(true);
    expect(fast.closed).toBe(false);
    expect(fast.sent).toHaveLength(7);
  });

  it('a failing send is reported and does not stop other streams', async () => {
    const errors: unknown[] = [];
    hub = createRealtimeHub({ onError: (e) => errors.push(e) });
    const broken = fakeSink();
    broken.send = () => Promise.reject(new Error('socket'));
    const ok = fakeSink();
    hub.connect(broken, info('ann', 's1'));
    hub.connect(ok, info('ann', 's2'));
    hub.publish('ann', 'x');
    await new Promise((r) => setTimeout(r, 0));
    expect(errors.length).toBeGreaterThan(0);
    expect(names(ok)).toEqual(['ready', 'x']);
  });

  it('closes streams whose session is no longer valid, and keeps them through an error', async () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    hub = createRealtimeHub({ revalidateMs: 1000, onError: (e) => errors.push(e) });
    let valid = true;
    let fail = false;
    const a = fakeSink();
    hub.connect(a, {
      ...info('ann'),
      stillValid: async () => {
        if (fail) throw new Error('db down');
        return valid;
      },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.closed).toBe(false);
    fail = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.closed).toBe(false);
    expect(errors).toHaveLength(1);
    fail = false;
    valid = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.closed).toBe(true);
    expect(hub.count()).toBe(0);
  });

  it('close() ends every stream', () => {
    hub = createRealtimeHub();
    const a = fakeSink();
    hub.connect(a, info('ann'));
    hub.close();
    expect(a.closed).toBe(true);
    expect(hub.count()).toBe(0);
  });
});

describe('EventBus seam', () => {
  it('a hub delivers what ANY publisher puts on the shared bus, session and role audiences too', () => {
    const bus = createMemoryEventBus();
    const first = createRealtimeHub({ bus });
    const second = createRealtimeHub({ bus });
    const onSecond = fakeSink();
    second.connect(onSecond, info('ann', 's2', 'admin'));
    first.publishToSession('s2', 'a');
    first.publishToRoles(['admin'], 'b');
    expect(names(onSecond)).toEqual(['ready', 'a', 'b']);
    first.close();
    second.close();
  });

  it('a bus that throws does not throw into the publisher', () => {
    const errors: unknown[] = [];
    const bus = createMemoryEventBus();
    bus.publish = () => {
      throw new Error('bus down');
    };
    hub = createRealtimeHub({ bus, onError: (e) => errors.push(e) });
    expect(() => hub?.publishToSession('s', 'x')).not.toThrow();
    expect(errors).toHaveLength(1);
  });

  it('hands subscribers the envelope as published, until unsubscribed', () => {
    const bus = createMemoryEventBus();
    const seen: EventEnvelope[] = [];
    const off = bus.subscribe((e) => seen.push(e));
    bus.publish({ id: 1, audience: { to: 'all' }, event: 'x', data: 1 });
    off();
    bus.publish({ id: 2, audience: { to: 'all' }, event: 'x', data: 2 });
    expect(seen.map((e) => e.id)).toEqual([1]);
  });
});
