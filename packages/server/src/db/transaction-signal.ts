import type { DbExecutor } from './types.ts';

/* Cancelling a transaction with an AbortSignal, shared by the three drivers.

   The contract: a signal already aborted when `transaction` is called throws before BEGIN and
   runs nothing. An abort while the callback runs rejects the transaction with the signal's
   reason at once and rolls back; the callback may still be running, so every statement it tries
   afterwards throws the same reason instead of reaching a connection that is rolled back or
   already back in the pool. Cancellation stops at COMMIT dispatch: an acknowledgment can arrive
   after a signal aborts, even if the database had already committed. */
export interface TxGuard {
  /** The executor the callback gets: it refuses statements once aborted or once the
      transaction is over. */
  wrap(tx: DbExecutor): DbExecutor;
  /** Starts `work` and settles with it, or rejects with the signal's reason as soon as it aborts.
      If the signal has already aborted (say, during BEGIN), `work` is never started. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Closes cancellation and statement admission immediately before dispatching COMMIT. */
  beginCommit(): void;
  /** Ends the transaction's life: later statements throw. Call before the connection is released. */
  end(): void;
}

export function createTxGuard(signal: AbortSignal): TxGuard {
  let over = false;
  let onAbort: (() => void) | undefined;
  const end = () => {
    over = true;
    if (onAbort) signal.removeEventListener('abort', onAbort);
    onAbort = undefined;
  };
  const refuse = (): never => {
    signal.throwIfAborted();
    throw new Error('transaction is over');
  };
  const gate = () => {
    if (over || signal.aborted) refuse();
  };
  return {
    wrap: (tx) => ({
      driver: tx.driver,
      query: async (sql, params) => {
        gate();
        return await tx.query(sql, params);
      },
      execute: async (sql, params) => {
        gate();
        return await tx.execute(sql, params);
      },
    }),
    run: <T>(start: () => Promise<T>) => {
      if (signal.aborted) return Promise.reject(signal.reason);
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      const work = new Promise<T>((resolve) => resolve(start()));
      return Promise.race([work, aborted]);
    },
    beginCommit: () => {
      signal.throwIfAborted();
      end();
    },
    end,
  };
}
