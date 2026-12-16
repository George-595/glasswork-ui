import type { DbClient } from '../db/types.ts';
import type { Clients } from './clients.ts';
import type { AgentOAuthUrls } from './metadata.ts';

/* What the sign-in's parts share: built once by `createAgentOAuth`, read by each part. */
export interface OAuthCore {
  db: DbClient;
  urls: AgentOAuthUrls;
  scope: string;
  clients: Clients;
  /** The `https:` hosts a client may send people back to (loopback is always allowed). */
  redirectHosts: readonly string[];
  now: () => Date;
  newId: () => string;
  /** Counts one call under a key in the shared counter; false once over `max` this minute. */
  hit: (key: string, max: number) => Promise<boolean>;
  token: {
    accessPrefix: string;
    refreshPrefix: string;
    accessTtlSeconds: number;
    refreshTtlMs: number;
  };
  connectionMs: number;
}
