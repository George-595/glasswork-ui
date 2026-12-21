import type { Logger } from '../log/logger.ts';
import { fingerprintOf } from './fingerprint.ts';

/* A crash the app cannot report from the database (the process is going down). `uncaughtException
   Monitor` observes without changing Node's exit: the default exit still follows. With Node 24's
   default `--unhandled-rejections=throw` an unhandled rejection arrives here too (origin
   `unhandledRejection`), unless the app has its own `unhandledRejection` listener, in which case
   this is not installed there. One JSON line: origin, error type and fingerprint. Never the
   message or the stack. */

const ORIGINS = new Set(['uncaughtException', 'unhandledRejection']);

/** Returns the unsubscribe. */
export function watchProcess(
  log: Logger,
  o: { root?: string; release?: string | null } = {},
): () => void {
  const listener = (err: unknown, origin: string): void => {
    try {
      const fp = fingerprintOf(
        { source: 'process', location: 'process', error: err },
        o.root ?? process.cwd(),
      );
      log.error('process crashed', {
        origin: ORIGINS.has(origin) ? origin : 'unknown',
        errorType: fp.errorType,
        fingerprint: fp.fingerprint,
        ...(o.release ? { release: o.release } : {}),
      });
    } catch {
      // the process is already going down
    }
  };
  process.on('uncaughtExceptionMonitor', listener);
  return () => {
    process.off('uncaughtExceptionMonitor', listener);
  };
}
