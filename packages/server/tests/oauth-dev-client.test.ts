import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_TARGETS } from '../src/db/test-databases.ts';
import type { DbClient } from '../src/db/types.ts';
import { createAgentOAuth, DEV_PROOF_CLIENT_ID } from '../src/oauth/index.ts';
import { type Harness, pkce, startHarness } from './agent-harness.ts';

/* `devClient`: a pre-registered client for a local run, never for production. */

const target = TEST_TARGETS.find((t) => t.available);

describe('devClient is refused in production', () => {
  const options = {
    db: {} as DbClient,
    store: { hit: async () => true },
    origin: 'https://app.example',
    consentPath: '/connect/agent',
    ip: () => 'x',
    devClient: true,
  };

  it('throws at creation when NODE_ENV is production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => createAgentOAuth(options)).toThrow(/devClient.*refused in production/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('creates when NODE_ENV is anything else, and a production app without it is untouched', () => {
    vi.stubEnv('NODE_ENV', 'development');
    try {
      expect(() => createAgentOAuth(options)).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => createAgentOAuth({ ...options, devClient: false })).not.toThrow();
      expect(() => createAgentOAuth({ ...options, devClient: undefined })).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(!target)('the dev client at /oauth/authorize', () => {
  let on: Harness;
  let off: Harness;
  beforeAll(async () => {
    on = await startHarness(target as NonNullable<typeof target>, { oauth: { devClient: true } });
    off = await startHarness(target as NonNullable<typeof target>);
  });
  afterAll(async () => {
    await on.close();
    await off.close();
  });

  const authorize = (h: Harness, redirectUri: string) =>
    h.authorize({ client_id: DEV_PROOF_CLIENT_ID, redirect_uri: redirectUri }, pkce());

  it('resolves with a loopback callback on any port, and sends the person to consent', async () => {
    for (const uri of ['http://127.0.0.1:41999/cb', 'http://localhost:7/anything']) {
      const res = await authorize(on, uri);
      expect(res.status).toBe(302);
      const to = new URL(res.headers.get('location') ?? '', on.origin);
      expect(to.pathname).toBe('/connect/agent');
      expect(to.searchParams.get('req')).toBeTruthy();
    }
  });

  it('refuses an https callback that is not on redirectHosts, and allows one that is', async () => {
    const refused = await authorize(on, 'https://elsewhere.example/cb');
    expect(refused.status).toBe(400);
    expect(refused.headers.get('location')).toBeNull();
    const listed = await startHarness(target as NonNullable<typeof target>, {
      oauth: { devClient: true, redirectHosts: ['elsewhere.example'] },
    });
    try {
      expect((await authorize(listed, 'https://elsewhere.example/cb')).status).toBe(302);
    } finally {
      await listed.close();
    }
  });

  it('does not exist unless it is asked for', async () => {
    const res = await authorize(off, 'http://127.0.0.1:41999/cb');
    expect(res.status).toBe(400);
  });
});
