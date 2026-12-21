import { describe, expect, it } from 'vitest';
import { describeEnv, EnvError, readServerEnv } from './env.ts';

describe('readServerEnv', () => {
  it('applies the .env.example defaults when nothing is set', () => {
    const env = readServerEnv({});
    expect(env.apiHost).toBe('127.0.0.1');
    expect(env.apiPort).toBe(8787);
    expect(env.databaseUrl).toBe('sqlite::memory:');
    expect(env.allowedOrigins).toEqual([
      'http://127.0.0.1:5173',
      'http://localhost:5173',
      'http://127.0.0.1:8787',
      'http://localhost:8787',
    ]);
    expect(env.llm.defaultProvider).toBe('anthropic');
    expect(env.llm.timeoutMs).toBe(120_000);
    expect(env.llm.anthropic).toEqual({
      apiKey: undefined,
      model: 'claude-opus-5-6',
      fallbacks: 'default',
    });
    expect(env.llm.gemini).toEqual({ apiKey: undefined, model: 'gemini-flash-latest' });
  });

  it('treats empty strings as unset', () => {
    const env = readServerEnv({
      API_PORT: '',
      ANTHROPIC_API_KEY: '',
      DATABASE_URL: '   ',
      LLM_PROVIDER: '',
    });
    expect(env.apiPort).toBe(8787);
    expect(env.llm.anthropic.apiKey).toBeUndefined();
    expect(env.databaseUrl).toBe('sqlite::memory:');
    expect(env.llm.defaultProvider).toBe('anthropic');
  });

  it("adds ALLOWED_ORIGINS to the app's own origins and drops blanks", () => {
    const env = readServerEnv({ ALLOWED_ORIGINS: 'https://a.example, ,https://b.example' });
    expect(env.allowedOrigins).toEqual([
      'http://127.0.0.1:5173',
      'http://localhost:5173',
      'http://127.0.0.1:8787',
      'http://localhost:8787',
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('names the variable, not its value, for a bad port', () => {
    for (const bad of ['99999', 'abc', '0']) {
      const message = thrownMessage(() => readServerEnv({ API_PORT: bad }));
      expect(message).toContain('API_PORT');
      expect(message).not.toContain(bad);
    }
    expect(() => readServerEnv({ API_PORT: 'abc' })).toThrow(EnvError);
  });

  it('rejects an unknown provider without echoing it', () => {
    const message = thrownMessage(() => readServerEnv({ LLM_PROVIDER: 'openai-secret-value' }));
    expect(message).toContain('LLM_PROVIDER');
    expect(message).not.toContain('openai-secret-value');
  });

  it('takes AGENT_REDIRECT_HOSTS as bare host names and refuses anything else by name', () => {
    expect(
      readServerEnv({ AGENT_REDIRECT_HOSTS: ' Agent.Example.com , *.tools.example.com ' })
        .agentRedirectHosts,
    ).toEqual(['agent.example.com', '*.tools.example.com']);
    for (const bad of [
      'evil.com:8443',
      'https://evil.com',
      'evil.com/cb',
      'user@evil.com',
      'localhost',
    ]) {
      const message = thrownMessage(() => readServerEnv({ AGENT_REDIRECT_HOSTS: bad }));
      expect(message).toContain('AGENT_REDIRECT_HOSTS');
    }
  });

  it('takes AGENT_CLIENT_HOSTS like AGENT_REDIRECT_HOSTS (empty: any https host) and refuses bad values by name', () => {
    expect(readServerEnv({}).agentClientHosts).toEqual([]);
    expect(
      readServerEnv({ AGENT_CLIENT_HOSTS: ' Claude.ai , *.tools.example.com ' }).agentClientHosts,
    ).toEqual(['claude.ai', '*.tools.example.com']);
    for (const bad of ['https://claude.ai', 'claude.ai:443', 'claude.ai/x', 'localhost']) {
      expect(thrownMessage(() => readServerEnv({ AGENT_CLIENT_HOSTS: bad }))).toContain(
        'AGENT_CLIENT_HOSTS',
      );
    }
  });

  it('takes AGENT_DEV_CLIENT as a flag, off by default, and refuses it in production by name', () => {
    expect(readServerEnv({}).agentDevClient).toBe(false);
    expect(readServerEnv({ AGENT_DEV_CLIENT: 'true' }).agentDevClient).toBe(true);
    expect(thrownMessage(() => readServerEnv({ AGENT_DEV_CLIENT: 'maybe' }))).toContain(
      'AGENT_DEV_CLIENT',
    );
    const production = {
      NODE_ENV: 'production',
      AGENT_DEV_CLIENT: 'true',
      ADMIN_PASSWORD: 'a-long-production-password',
      ADMIN_EMAIL: 'owner@example.com',
      DATABASE_URL: 'postgres://u:p@h/db',
      APP_BASE_URL: 'https://app.example.org',
      MAIL_TRANSPORT: 'log',
    };
    expect(thrownMessage(() => readServerEnv(production))).toContain('AGENT_DEV_CLIENT');
    // the same production settings without the flag are fine
    const { AGENT_DEV_CLIENT: _off, ...without } = production;
    expect(() => readServerEnv(without)).not.toThrow();
  });

  it('rejects a bad timeout and a bad fallbacks switch by name', () => {
    expect(() => readServerEnv({ LLM_TIMEOUT_MS: 'soon' })).toThrow(/LLM_TIMEOUT_MS/);
    expect(() => readServerEnv({ ANTHROPIC_FALLBACKS: 'maybe' })).toThrow(/ANTHROPIC_FALLBACKS/);
  });
});

describe('tracing, release and the dev throw route', () => {
  const production = {
    NODE_ENV: 'production',
    ADMIN_PASSWORD: 'a-long-production-password',
    ADMIN_EMAIL: 'owner@example.com',
    DATABASE_URL: 'postgres://u:p@h/db',
    APP_BASE_URL: 'https://app.example.org',
    MAIL_TRANSPORT: 'log',
  };

  it('is off by default, with every trace recorded and no release', () => {
    const env = readServerEnv({});
    expect(env.tracing).toEqual({ mode: 'off', ratio: 1 });
    expect(env.release).toBeNull();
    expect(env.errorsDevThrow).toBe(false);
  });

  it('takes TRACING off or log, and refuses anything else by name (otlp included)', () => {
    expect(readServerEnv({ TRACING: 'log' }).tracing.mode).toBe('log');
    expect(readServerEnv({ TRACING: 'off' }).tracing.mode).toBe('off');
    expect(thrownMessage(() => readServerEnv({ TRACING: 'otlp' }))).toMatch(/TRACING=otlp/);
    expect(thrownMessage(() => readServerEnv({ TRACING: 'jaeger' }))).toContain('TRACING');
  });

  it('keeps TRACE_SAMPLE_RATIO between 0 and 1', () => {
    expect(readServerEnv({ TRACE_SAMPLE_RATIO: '0' }).tracing.ratio).toBe(0);
    expect(readServerEnv({ TRACE_SAMPLE_RATIO: '0.25' }).tracing.ratio).toBe(0.25);
    expect(readServerEnv({ TRACE_SAMPLE_RATIO: '1' }).tracing.ratio).toBe(1);
    for (const bad of ['1.5', '-0.1', 'half', '1e-1', 'NaN', '0.5.5']) {
      expect([bad, thrownMessage(() => readServerEnv({ TRACE_SAMPLE_RATIO: bad }))]).toEqual([
        bad,
        expect.stringContaining('TRACE_SAMPLE_RATIO'),
      ]);
    }
  });

  it('reads the release from each variable in turn, and null when it is not a plain token', () => {
    expect(readServerEnv({ APP_RELEASE: 'v1.2.3' }).release).toBe('v1.2.3');
    expect(readServerEnv({ RAILWAY_GIT_COMMIT_SHA: 'abc123' }).release).toBe('abc123');
    expect(readServerEnv({ VERCEL_GIT_COMMIT_SHA: 'def456' }).release).toBe('def456');
    expect(readServerEnv({ APP_RELEASE: 'first', RAILWAY_GIT_COMMIT_SHA: 'second' }).release).toBe(
      'first',
    );
    expect(readServerEnv({ APP_RELEASE: 'x'.repeat(60) }).release).toBe('x'.repeat(40));
    expect(readServerEnv({ APP_RELEASE: 'has space' }).release).toBeNull();
    expect(readServerEnv({ APP_RELEASE: 'a@b.example' }).release).toBeNull();
  });

  it('takes ERRORS_DEV_THROW as a flag and refuses it in production by name', () => {
    expect(readServerEnv({ ERRORS_DEV_THROW: 'true' }).errorsDevThrow).toBe(true);
    expect(thrownMessage(() => readServerEnv({ ERRORS_DEV_THROW: 'maybe' }))).toContain(
      'ERRORS_DEV_THROW',
    );
    expect(
      thrownMessage(() => readServerEnv({ ...production, ERRORS_DEV_THROW: 'true' })),
    ).toContain('ERRORS_DEV_THROW');
    expect(() => readServerEnv(production)).not.toThrow();
  });

  it('S7: refuses ERRORS_DEV_THROW wherever the server is not a local run, even with NODE_ENV unset', () => {
    const refused = (extra: Record<string, string>) =>
      thrownMessage(() => readServerEnv({ ERRORS_DEV_THROW: 'true', ...extra }));
    // Railway: NODE_ENV may be unset; any RAILWAY_* variable is enough
    expect(refused({ RAILWAY_ENVIRONMENT: 'production' })).toContain('ERRORS_DEV_THROW');
    expect(refused({ RAILWAY_GIT_COMMIT_SHA: 'abc1234' })).toContain('ERRORS_DEV_THROW');
    // opened up: a published port, or a public host name
    expect(refused({ ALLOW_NON_LOOPBACK: 'true', API_HOST: '0.0.0.0' })).toContain(
      'ERRORS_DEV_THROW',
    );
    expect(
      refused({
        ALLOW_NON_LOOPBACK: 'true',
        API_HOST: '127.0.0.1',
        PUBLIC_HOSTS: 'app.example.test',
      }),
    ).toContain('ERRORS_DEV_THROW');
    expect(refused({ VERCEL: '1' })).toContain('ERRORS_DEV_THROW');
    // a blank RAILWAY_* is not "present", and a plain local run still works
    expect(
      readServerEnv({ ERRORS_DEV_THROW: 'true', RAILWAY_ENVIRONMENT: '  ' }).errorsDevThrow,
    ).toBe(true);
    expect(
      readServerEnv({ ERRORS_DEV_THROW: 'true', API_HOST: 'localhost', NODE_ENV: 'development' })
        .errorsDevThrow,
    ).toBe(true);
    // without the flag none of these matters
    expect(() => readServerEnv({ RAILWAY_ENVIRONMENT: 'production' })).not.toThrow();
  });
});

describe('describeEnv', () => {
  it('shows set or missing, never a secret value, and redacts the database password', () => {
    const env = readServerEnv({
      ANTHROPIC_API_KEY: 'sk-ant-test-secret-123',
      DATABASE_URL: 'postgres://george:pw-secret-456@db.example:5432/app',
    });
    const described = describeEnv(env);
    const text = JSON.stringify(described);

    expect(described.ANTHROPIC_API_KEY).toBe('set');
    expect(described.GEMINI_API_KEY).toBe('missing');
    expect(described.DATABASE_URL).toBe('postgres://db.example:5432/app');
    expect(text).not.toContain('sk-ant-test-secret-123');
    expect(text).not.toContain('pw-secret-456');
  });
});

/* Returns the message a call throws, or '' if it does not throw. */
function thrownMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return '';
}

describe('readServerEnv on Vercel', () => {
  const vercel = {
    VERCEL: '1',
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://u:p@h/db',
    ADMIN_EMAIL: 'owner@example.com',
    ADMIN_PASSWORD: 'a-long-enough-password',
    MAIL_TRANSPORT: 'log',
    VERCEL_URL: 'app-abc123.vercel.app',
    VERCEL_PROJECT_PRODUCTION_URL: 'app.example.org',
  };

  it('trusts the proxy, answers the deployment hosts and does not serve the client', () => {
    const env = readServerEnv(vercel);
    expect(env.vercel).toBe(true);
    expect(env.trustProxy).toBe(true);
    expect(env.serveDist).toBe(false);
    expect(env.ssr).toBe('off');
    expect(env.dbPoolMax).toBe(3);
    expect(env.publicHosts).toEqual(['app-abc123.vercel.app', 'app.example.org']);
    expect(env.allowedOrigins).toContain('https://app.example.org');
    expect(env.appBaseUrl).toBe('https://app.example.org');
    expect(env.auth.cookieSecure).toBe(true);
  });

  it('prefers APP_BASE_URL and lets its host in too', () => {
    const env = readServerEnv({ ...vercel, APP_BASE_URL: 'https://friends.example.org' });
    expect(env.appBaseUrl).toBe('https://friends.example.org');
    expect(env.publicHosts).toContain('friends.example.org');
  });

  it('changes nothing off Vercel', () => {
    const env = readServerEnv({
      ...vercel,
      VERCEL: undefined,
      APP_BASE_URL: 'https://a.example.org',
    });
    expect(env.vercel).toBe(false);
    expect(env.trustProxy).toBe(false);
    expect(env.publicHosts).toEqual([]);
    expect(env.dbPoolMax).toBe(10);
  });
});

describe('SSR_MODE: who answers page requests', () => {
  const production = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://u:p@h/db',
    ADMIN_EMAIL: 'owner@example.com',
    ADMIN_PASSWORD: 'a-long-enough-password',
    MAIL_TRANSPORT: 'log',
    APP_BASE_URL: 'https://app.example.org',
  };

  it('is the built server render in production, Vite inside the process in development', () => {
    expect(readServerEnv(production).ssr).toBe('dist');
    const dev = readServerEnv({});
    expect(dev.ssr).toBe('dev');
    expect(dev.webPort).toBe(5173);
  });

  it('can be switched off for an API-only server', () => {
    expect(readServerEnv({ SSR_MODE: 'off' }).ssr).toBe('off');
  });

  it('refuses nonsense, Vite in production and the built render without the built client', () => {
    expect(() => readServerEnv({ SSR_MODE: 'yes' })).toThrow('SSR_MODE must be');
    expect(() => readServerEnv({ ...production, SSR_MODE: 'dev' })).toThrow('development only');
    expect(() => readServerEnv({ SSR_MODE: 'dist' })).toThrow('SERVE_DIST');
  });
});
