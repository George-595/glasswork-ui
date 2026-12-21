import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArgs, runProof } from './trace-proof.mjs';

const script = fileURLToPath(new URL('./trace-proof.mjs', import.meta.url));
const good = [
  '--base',
  'http://127.0.0.1:3000/',
  '--email',
  'admin@example.test',
  '--password',
  'pw-Zq81',
];

const FP = { type: 'a'.repeat(32), range: 'b'.repeat(32) };
const COOKIE = 'session=s3ss10n-value';

/** A fake app that behaves as the spec says the template does, and can be made to misbehave. */
function fakeApp({ leak = false, noRising = false, lateCapture = 0, wrongLink = false } = {}) {
  const groups = new Map();
  const notes = [];
  let pendingCaptures = [];
  const capture = (kind) => {
    const fp = FP[kind];
    const errorType = kind === 'type' ? 'TypeError' : 'RangeError';
    let g = groups.get(fp);
    const link = `/admin/errors#${wrongLink ? fp.slice(0, 8) : fp}`;
    if (!g) {
      g = {
        fingerprint: fp,
        status: 'open',
        count: 0,
        location: 'POST /api/dev/throw',
        errorType,
        lastRelease: null,
        lastTraceId: 't'.repeat(32),
        alerts: [],
        risen: false,
      };
      groups.set(fp, g);
      g.count = 1;
      notes.unshift({ title: 'New error', body: 'x', link });
      g.alerts.push({ reason: 'new', status: 'in_app' });
      return;
    }
    g.count++;
    if (g.status === 'resolved') {
      g.status = 'open';
      notes.unshift({ title: 'Error is back', body: 'x', link });
      g.alerts.push({ reason: 'regressed', status: 'in_app' });
    }
    if (g.count >= 20 && !g.risen && !noRising) {
      g.risen = true;
      notes.unshift({ title: 'Error is rising', body: 'x', link });
      g.alerts.push({ reason: 'rising', status: 'in_app' });
    }
  };
  const json = (status, body, headers = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  let listCalls = 0;
  const fetch = async (input, init = {}) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : {};
    if (url.pathname === '/api/auth/login')
      return body.password === 'pw-Zq81'
        ? json(200, { ok: true }, { 'set-cookie': `${COOKIE}; Path=/; HttpOnly` })
        : json(401, {});
    if (!(init.headers?.cookie ?? '').includes(COOKIE)) return json(401, {});
    if (url.pathname === '/api/dev/throw') {
      const job = () => capture(body.kind);
      if (lateCapture) pendingCaptures.push(job);
      else job();
      return json(500, {
        ok: false,
        error: {
          code: 'internal_error',
          message: 'Something went wrong on the server.',
          errorId: 'req-12345678',
        },
      });
    }
    const name = /^\/api\/actions\/(.+)$/.exec(url.pathname)?.[1];
    if (!name) return json(404, {});
    if (lateCapture && ++listCalls % lateCapture === 0) {
      for (const job of pendingCaptures) job();
      pendingCaptures = [];
    }
    const i = body.input ?? {};
    const out = (result) => json(200, { ok: true, result });
    if (name === 'list_errors')
      return out({
        groups: [...groups.values()].map(({ alerts: _alerts, risen: _risen, ...g }) => g),
      });
    if (name === 'list_notifications') {
      if (!(i.limit >= 1 && i.limit <= 50)) return json(400, {});
      /* a dev database also holds seeded notifications, one naming the loopback address */
      const seeded = { title: 'New sign-in', body: 'from 127.0.0.1', link: '/settings/sessions' };
      return out({ notifications: [...notes, seeded], nextCursor: null });
    }
    if (name === 'set_error_status') {
      const g = groups.get(i.fingerprint);
      const ok = g?.status === i.from;
      if (ok) g.status = i.to;
      return out({ changed: ok });
    }
    if (name === 'get_error') {
      const g = groups.get(i.fingerprint);
      const now = Date.now();
      return out({
        ...g,
        sample: [
          {
            name: 'POST /api/dev/throw',
            startTime: now,
            endTime: now + 3,
            status: 'error',
            attributes: leak ? { 'client.address': '127.0.0.1' } : {},
          },
        ],
        alerts: g.alerts,
      });
    }
    return json(404, {});
  };
  return { fetch, groups, notes };
}

const run = async (app, extra = {}) => {
  const lines = [];
  const failed = await runProof(parseArgs(good), {
    fetch: app.fetch,
    log: (l) => lines.push(l),
    wait: async () => {},
    polls: 5,
    ...extra,
  });
  return { failed, lines };
};

test('parses the contract: base origin, the password from the environment', () => {
  const o = parseArgs(good);
  assert.equal(o.base, 'http://127.0.0.1:3000');
  assert.equal(o.allowRemoteBase, false);
  const env = parseArgs(good.slice(0, 4), { PROOF_PASSWORD: 'from-env' });
  assert.equal(env.password, 'from-env');
  assert.throws(() => parseArgs(good.slice(0, 4), {}), /--password is required/);
  assert.throws(() => parseArgs(good.slice(2)), /--base is required/);
  assert.throws(() => parseArgs([...good, '--bogus', 'x']), /unknown option: --bogus/);
  assert.throws(() => parseArgs([...good, 'stray']), /unexpected argument/);
  assert.throws(() => parseArgs(['--base', 'ftp://x', ...good.slice(2)]), /http: or https:/);
  assert.throws(() => parseArgs([...good, '--email']), /--email needs a value/);
});

test('a remote --base must be https even with --allow-remote-base (N4)', () => {
  const plain = ['--base', 'http://app.example.test', ...good.slice(2), '--allow-remote-base'];
  assert.throws(() => parseArgs(plain), /must be https: when it is not this machine/);
  const secure = ['--base', 'https://app.example.test', ...good.slice(2), '--allow-remote-base'];
  assert.equal(parseArgs(secure).base, 'https://app.example.test');
  // this machine may stay http
  assert.equal(parseArgs(good).base, 'http://127.0.0.1:3000');
});

test('the help prefers the environment variable to --password (N4)', () => {
  const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.match(help.stdout, /Prefer the PROOF_PASSWORD environment variable/);
  assert.match(help.stdout, /visible to other users in `ps`/);
});

test('a non-loopback --base is refused unless --allow-remote-base is given', () => {
  const remote = ['--base', 'https://app.example.test', ...good.slice(2)];
  assert.throws(() => parseArgs(remote), /--base must be this machine/);
  assert.equal(parseArgs([...remote, '--allow-remote-base']).base, 'https://app.example.test');
  for (const host of ['http://localhost:1', 'http://[::1]:1', 'http://127.0.0.1:1'])
    assert.doesNotThrow(() => parseArgs(['--base', host, ...good.slice(2)]));
  /* a look-alike host is not loopback */
  assert.throws(
    () => parseArgs(['--base', 'http://127.0.0.1.evil.test', ...good.slice(2)]),
    /this machine/,
  );
});

test('--help prints the usage and exits 0; a bad call prints it and exits 2', () => {
  const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--allow-remote-base/);
  const bad = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--base is required/);
  const remote = spawnSync(
    process.execPath,
    [script, '--base', 'https://prod.example.test', '--email', 'a@b.test', '--password', 'x'],
    { encoding: 'utf8' },
  );
  assert.equal(remote.status, 2);
  assert.match(remote.stderr, /this machine/);
});

test('an app that behaves as specified passes every step, and no line holds a secret', async () => {
  const { failed, lines } = await run(fakeApp());
  assert.equal(failed, 0, lines.join('\n'));
  assert.match(lines.at(-1), /^PASS\s+9 steps/);
  assert.ok(lines.some((l) => /span\s+POST \/api\/dev\/throw/.test(l)));
  const text = lines.join('\n');
  for (const secret of ['pw-Zq81', 's3ss10n-value']) assert.ok(!text.includes(secret));
});

test('capture that lands a little later is waited for', async () => {
  const { failed, lines } = await run(fakeApp({ lateCapture: 3 }), { polls: 20 });
  assert.equal(failed, 0, lines.join('\n'));
});

test('a missing "Error is rising" alert fails the run', async () => {
  const { failed, lines } = await run(fakeApp({ noRising: true }));
  assert.equal(failed, 1);
  assert.match(lines.at(-2), /^FAIL\s+\d+\s+20 range throws/);
});

test('an alert link that holds a short fingerprint fails the run', async () => {
  const { failed, lines } = await run(fakeApp({ wrongLink: true }));
  assert.equal(failed, 1);
  assert.match(lines.at(-2), /^FAIL.*list_notifications/);
});

test('a value from the request leaking into a stored span fails the leak scan', async () => {
  const { failed, lines } = await run(fakeApp({ leak: true }));
  assert.equal(failed, 1);
  assert.match(lines.at(-2), /^FAIL\s+---\s+leak scan: found the loopback address/);
  assert.ok(!lines.join('\n').includes('s3ss10n-value'));
});

test('a wrong sign-in stops at the first step; an unreachable app is a failed run, not a crash', async () => {
  const bad = [];
  const failed = await runProof(parseArgs([...good.slice(0, 4), '--password', 'nope']), {
    fetch: fakeApp().fetch,
    log: (l) => bad.push(l),
  });
  assert.equal(failed, 1);
  assert.match(bad[0], /^FAIL\s+401\s+sign in/);
  const down = [];
  const f2 = await runProof(parseArgs(good), {
    fetch: async () => {
      throw new Error('connect ECONNREFUSED');
    },
    log: (l) => down.push(l),
  });
  assert.equal(f2, 1);
  assert.match(down[0], /ECONNREFUSED/);
});
