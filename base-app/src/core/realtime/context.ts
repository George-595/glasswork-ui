import { createContext } from 'react';

/* The realtime stream's shared types, its context and its backoff (RealtimeProvider.tsx holds the
   provider itself, so that file exports components only). */
export type RealtimeStatus = 'connecting' | 'open' | 'reconnecting' | 'paused' | 'closed';

/** The part of EventSource this uses (a fake in tests). */
export interface EventSourceLike {
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}

export interface RealtimeContextValue {
  status: RealtimeStatus;
  /** Listens for one event name. `resync` is synthetic: it fires after the stream came back from a gap. Returns the unsubscribe. */
  subscribe(event: string, handler: (data: unknown) => void): () => void;
}

export const RealtimeContext = createContext<RealtimeContextValue>({
  status: 'closed',
  subscribe: () => () => {},
});

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
}

/** Full-jitter-ish exponential backoff: between half and all of min(max, base * 2^attempt). */
export function backoffDelay(
  attempt: number,
  { baseMs = 1000, maxMs = 30_000 }: BackoffOptions = {},
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 20));
  return Math.round(ceiling * (0.5 + random() * 0.5));
}
