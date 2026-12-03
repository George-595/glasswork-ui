import { useCallback, useMemo, useRef, useState } from 'react';

/* useOptimisticState: show the result of an action at once, before the server answers, and take
   it back if the server says no (optimistic UI, with rollback).

   The screen keeps the confirmed value (what the server last said) as it always has. Each `run`
   adds a predicted action on top; the value shown is the confirmed value with every pending
   action applied in order. When the action's promise settles, its prediction is dropped: on
   success the caller has already put the server's answer into the confirmed value, on failure
   the screen falls back to the truth by itself. Because predictions are re-applied to whatever
   the confirmed value is now, a realtime refresh or a second tap in flight never loses a change.

   Use it for small, reversible changes people make often (a count, a toggle, a move). Never for
   money, deletes that matter or signed commands: those show a pending state, then the answer.
   `apply` must be pure; a module-level function keeps it stable between renders. */
export interface OptimisticState<T, A> {
  /** The confirmed value with every pending action applied. */
  value: T;
  /** True while any action is waiting for its answer. */
  pending: boolean;
  /** Show `action` at once, run `commit`, drop the prediction when it settles. Rethrows. */
  run: <R>(action: A, commit: () => Promise<R>) => Promise<R>;
}

export function useOptimisticState<T, A>(
  confirmed: T,
  apply: (state: T, action: A) => T,
): OptimisticState<T, A> {
  const [queue, setQueue] = useState<readonly { id: number; action: A }[]>([]);
  const next = useRef(0);

  const run = useCallback(async <R>(action: A, commit: () => Promise<R>): Promise<R> => {
    next.current += 1;
    const id = next.current;
    setQueue((q) => [...q, { id, action }]);
    try {
      return await commit();
    } finally {
      setQueue((q) => q.filter((p) => p.id !== id));
    }
  }, []);

  const value = useMemo(
    () => queue.reduce((state, p) => apply(state, p.action), confirmed),
    [queue, confirmed, apply],
  );

  return { value, pending: queue.length > 0, run };
}
