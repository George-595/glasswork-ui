import { ActionError } from '../actions/registry.ts';
import { randomToken, sha256Hex } from '../agents/hash.ts';
import { oauthStore } from '../agents/oauth-store.ts';
import { redirectFacts, redirectWith } from './authorize.ts';
import type { OAuthCore } from './core.ts';

/* The consent page's calls: read a request, approve it, deny it. Every one is the signed-in
   person's and nobody else's: the first person to read a pending request binds it, and anyone
   else gets the answer an unknown id gets (`request_not_found`). The app's page calls these
   through actions (`agent: false`, so an agent can never approve itself).

   Approving creates the connection and a single-use code (60 s) in one transaction that also
   marks the request granted, so one request can make one code. */

export const CODE_TTL_MS = 60_000;

export interface RequestPerson {
  id: string;
  name: string;
}
/** What the page shows. Any host can call itself "Claude Code", so the hosts are shown too. */
export interface RequestView {
  requestId: string;
  clientName: string;
  /** The host of the client's id (its metadata document), or the id itself when it is no URL. */
  clientHost: string;
  redirectHost: string;
  /** The callback leads back to the person's own computer. */
  loopback: boolean;
  /** A name for the connection the person can change. */
  defaultLabel: string;
  expiresAt: string;
}

const notFound = (): ActionError =>
  new ActionError('not_found', 'request_not_found', 'This request is not found.');

function hostOfClientId(clientId: string): string {
  try {
    return new URL(clientId).host;
  } catch {
    return clientId;
  }
}

export function createRequests(core: OAuthCore) {
  const { db } = core;
  const repo = oauthStore(db);

  /** The request, when it is this person's and still pending; else `request_not_found`. */
  async function mine(person: RequestPerson, id: string, bind: boolean) {
    const r = await repo.request(id);
    const at = core.now();
    if (r?.status !== 'pending' || Date.parse(r.expiresAt) <= at.getTime()) throw notFound();
    if (r.userId === null) {
      if (!bind || !(await repo.bindUser(id, person.id, at))) throw notFound();
    } else if (r.userId !== person.id) {
      throw notFound();
    }
    return r;
  }

  return {
    async readRequest(reqId: string, person: RequestPerson): Promise<RequestView> {
      const r = await mine(person, reqId, true);
      const facts = redirectFacts(r.redirectUri);
      return {
        requestId: r.id,
        clientName: r.clientName,
        clientHost: hostOfClientId(r.clientId),
        redirectHost: facts.host,
        loopback: facts.loopback,
        defaultLabel: r.clientName,
        expiresAt: r.expiresAt,
      };
    },

    async approveRequest(
      reqId: string,
      person: RequestPerson,
      options: { label?: string } = {},
    ): Promise<{ redirectTo: string; connectionId: string }> {
      const r = await mine(person, reqId, false);
      const code = randomToken(32);
      const at = core.now();
      const connectionId = core.newId();
      const label = (options.label ?? '').trim().slice(0, 120) || r.clientName;
      const made = await db.transaction(async (tx) => {
        const t = oauthStore(tx);
        if (!(await t.markGranted(r.id, person.id, connectionId, at))) return false;
        await t.insertConnection(
          {
            id: connectionId,
            userId: person.id,
            clientId: r.clientId,
            clientName: r.clientName,
            label,
            expiresAt: new Date(at.getTime() + core.connectionMs),
          },
          at,
        );
        await t.insertCode(
          {
            id: core.newId(),
            codeHash: sha256Hex(code),
            requestId: r.id,
            connectionId,
            userId: person.id,
            expiresAt: new Date(at.getTime() + CODE_TTL_MS),
          },
          at,
        );
        return true;
      });
      if (!made) throw notFound();
      return {
        redirectTo: redirectWith(r.redirectUri, core.urls.issuer, { code, state: r.state }),
        connectionId,
      };
    },

    async denyRequest(reqId: string, person: RequestPerson): Promise<{ redirectTo: string }> {
      const r = await mine(person, reqId, false);
      if (!(await repo.markDenied(r.id, person.id, core.now()))) throw notFound();
      return {
        redirectTo: redirectWith(r.redirectUri, core.urls.issuer, {
          error: 'access_denied',
          state: r.state,
        }),
      };
    },
  };
}
export type Requests = ReturnType<typeof createRequests>;
