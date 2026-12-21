#!/usr/bin/env node
/* Error capture and alerts, proved against a running app (the template with ERRORS_DEV_THROW=true).

   It signs a test admin in, makes the app throw on purpose through POST /api/dev/throw, and checks
   what the Errors actions and the notifications show: a new group and one "New error", a count with
   no second alert, "Error is back" after a resolve, "Error is rising" after 20, the stored spans and
   alert rows, and a leak scan. One line per step with the HTTP status; the exit code is 0 only if
   every step matched. It never prints the password, the session or any answer body.

     PROOF_PASSWORD='...' glasswork-trace-proof --base http://127.0.0.1:3000 --email admin@example.test
       [--allow-remote-base]

   Run it against a local server with a fresh database and test data, never against production: it
   fills the Errors page with dev throws. Use a password that is not a common word (the leak scan
   looks for it as text). Plain Node 24, no dependency. */
import { pathToFileURL } from 'node:url';

export const USAGE = `glasswork-trace-proof: prove error capture, grouping and alerts against a running app.

  --base <url>           the app's origin, e.g. http://127.0.0.1:3000 (required)
  --email <email>        a test admin's email (required)
  --password <password>  that user's password. Prefer the PROOF_PASSWORD environment variable: an
                         argument is visible to other users in \`ps\` and kept in shell history
  --allow-remote-base    allow a --base that is not this machine (127.0.0.1, [::1] or localhost);
                         it must then be https:, so the password never crosses a network in clear
  --help                 this text

The app must run with ERRORS_DEV_THROW=true (refused in production) on a fresh database.
`;

const VALUE_FLAGS = ['base', 'email', 'password'];
const BOOLEAN_FLAGS = ['help', 'allow-remote-base'];
const LOOPBACK_HOSTS = ['127.0.0.1', '[::1]', 'localhost'];
const FINGERPRINT = /^[0-9a-f]{32}$/;
const RISING_THROWS = 20;

/** Arguments to options, or an Error that says what is wrong. */
export function parseArgs(argv, env = {}) {
  const out = { help: false, allowRemoteBase: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`);
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (BOOLEAN_FLAGS.includes(name)) {
      out[name.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
      continue;
    }
    if (!VALUE_FLAGS.includes(name)) throw new Error(`unknown option: --${name}`);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    out[name] = value;
  }
  if (out.help) return out;
  out.password ??= env.PROOF_PASSWORD;
  for (const need of ['base', 'email', 'password']) {
    if (!out[need]) throw new Error(`--${need} is required`);
  }
  let base;
  try {
    base = new URL(out.base);
  } catch {
    throw new Error('--base must be a URL');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:')
    throw new Error('--base must be http: or https:');
  /* the proof signs a test user in with a password and fills the Errors page: this machine only */
  if (!LOOPBACK_HOSTS.includes(base.hostname) && !out.allowRemoteBase)
    throw new Error(
      '--base must be this machine (127.0.0.1, [::1] or localhost); pass --allow-remote-base to override',
    );
  if (!LOOPBACK_HOSTS.includes(base.hostname) && base.protocol !== 'https:')
    throw new Error('--base must be https: when it is not this machine');
  out.base = base.origin;
  return out;
}

class StepFailed extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the proof; resolves with the number of failed steps (0 = the whole flow matched). */
export async function runProof(
  options,
  { fetch: fetchImpl = fetch, log = console.log, wait = sleep, polls = 40, pollMs = 500 } = {},
) {
  const { base, email, password } = options;
  const steps = [];
  const step = (ok, status, text) => {
    steps.push(ok);
    log(`${ok ? 'ok  ' : 'FAIL'} ${status === null ? '---' : String(status).padStart(3)}  ${text}`);
    if (!ok) throw new StepFailed(text);
  };
  let cookie = '';
  /* every text the app gave back about errors, for the leak scan */
  const seen = [];
  const request = async (method, path, body) => {
    const res = await fetchImpl(new URL(path, base), {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON: the step that needed it fails */
    }
    return { status: res.status, headers: res.headers, text, json };
  };
  const action = async (name, input = {}) => {
    const res = await request('POST', `/api/actions/${encodeURIComponent(name)}`, { input });
    if (res.status === 200 && /^(list_errors|get_error|set_error_status)$/.test(name))
      seen.push(res.text);
    return { status: res.status, result: res.json?.result ?? null };
  };
  const throwOnce = (kind) => request('POST', '/api/dev/throw', { kind });
  const listGroups = async () => {
    const res = await action('list_errors', {});
    return { status: res.status, groups: res.result?.groups ?? [] };
  };
  const listNotes = async () => {
    const res = await request('POST', '/api/actions/list_notifications', {
      input: { limit: 50 },
    });
    /* only the Errors page's own notifications: a dev database also holds seeded ones */
    const notes = (res.json?.result?.notifications ?? []).filter((n) =>
      String(n.link ?? '').startsWith('/admin/errors'),
    );
    if (res.status === 200) seen.push(JSON.stringify(notes));
    return { status: res.status, notes };
  };
  const fingerprintOfLink = (link) => /#([0-9a-f]{32})$/.exec(link ?? '')?.[1] ?? null;
  const about = (notes, fingerprint, title) =>
    notes.filter((n) => n.title === title && fingerprintOfLink(n.link) === fingerprint);
  /* capture runs after the response: poll until the check passes or the wait is over */
  const eventually = async (read, ok) => {
    let last = await read();
    for (let i = 0; i < polls && !ok(last); i++) {
      await wait(pollMs);
      last = await read();
    }
    return last;
  };

  try {
    // 1. sign in
    const login = await request('POST', '/api/auth/login', { email, password });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    step(
      login.status === 200 && cookie !== '',
      login.status,
      'sign in as the test admin (POST /api/auth/login)',
    );

    // 2. a throw is a 500 with an errorId
    const thrown = await throwOnce('type');
    step(
      thrown.status === 500 && typeof thrown.json?.error?.errorId === 'string',
      thrown.status,
      'POST /api/dev/throw {kind: type}: 500 with an errorId',
    );

    // 3. one open group
    const first = await eventually(listGroups, (r) => r.groups.length >= 1);
    const group = first.groups[0];
    step(
      first.status === 200 &&
        first.groups.length === 1 &&
        group.status === 'open' &&
        group.count === 1 &&
        FINGERPRINT.test(group.fingerprint),
      first.status,
      `list_errors: 1 open group, count 1, ${group?.location ?? '?'} (${group?.errorType ?? '?'}), release ${group?.lastRelease ?? 'null'}`,
    );
    const fp = group.fingerprint;

    // 4. one "New error" whose link carries the group's fingerprint
    const afterNew = await eventually(
      listNotes,
      (r) => about(r.notes, fp, 'New error').length >= 1,
    );
    step(
      afterNew.status === 200 &&
        about(afterNew.notes, fp, 'New error').length === 1 &&
        afterNew.notes.length === 1,
      afterNew.status,
      'list_notifications: 1 Errors notification, "New error", its link holds the group fingerprint',
    );

    // 5. a second throw adds to the count and not to the notifications
    const again = await throwOnce('type');
    const counted = await eventually(
      listGroups,
      (r) => r.groups.find((g) => g.fingerprint === fp)?.count >= 2,
    );
    const afterAgain = await listNotes();
    step(
      again.status === 500 &&
        counted.groups.find((g) => g.fingerprint === fp)?.count === 2 &&
        afterAgain.notes.length === 1,
      counted.status,
      'throw again: count 2, still 1 notification',
    );

    // 6. resolve, throw again, "Error is back"
    const resolved = await action('set_error_status', {
      fingerprint: fp,
      from: 'open',
      to: 'resolved',
    });
    const back = await throwOnce('type');
    const afterBack = await eventually(
      listNotes,
      (r) => about(r.notes, fp, 'Error is back').length >= 1,
    );
    step(
      resolved.result?.changed === true &&
        back.status === 500 &&
        about(afterBack.notes, fp, 'Error is back').length === 1,
      afterBack.status,
      'set_error_status open to resolved, throw again: 1 "Error is back"',
    );

    // 7. a second error type is its own group; 20 of them are "rising" once
    for (let i = 0; i < RISING_THROWS; i++) {
      const r = await throwOnce('range');
      if (r.status !== 500)
        step(false, r.status, `POST /api/dev/throw {kind: range} #${i + 1}: expected 500`);
    }
    const rangeGroups = await eventually(
      listGroups,
      (r) =>
        r.groups.length >= 2 &&
        r.groups.some((g) => g.fingerprint !== fp && g.count >= RISING_THROWS),
    );
    const other = rangeGroups.groups.find((g) => g.fingerprint !== fp);
    const afterRising = await eventually(
      listNotes,
      (r) => other && about(r.notes, other.fingerprint, 'Error is rising').length >= 1,
    );
    step(
      Boolean(other) &&
        rangeGroups.groups.length === 2 &&
        other.count === RISING_THROWS &&
        about(afterRising.notes, other.fingerprint, 'Error is rising').length === 1,
      afterRising.status,
      `${RISING_THROWS} range throws: a second group (${other?.errorType ?? '?'}), 1 "Error is rising"`,
    );

    // 8. the stored sample and the alert rows
    const detail = await action('get_error', { fingerprint: fp });
    const spans = Array.isArray(detail.result?.sample) ? detail.result.sample : [];
    const alerts = Array.isArray(detail.result?.alerts) ? detail.result.alerts : [];
    for (const s of spans) {
      const ms = Math.max(0, Math.round(Number(s.endTime) - Number(s.startTime)));
      log(`       span  ${String(s.name)}  ${ms} ms  ${String(s.status)}`);
    }
    for (const a of alerts) log(`       alert ${String(a.reason)}  ${String(a.status)}`);
    step(
      detail.status === 200 &&
        spans.some((s) => typeof s.name === 'string' && s.name.includes('/api/dev/throw')) &&
        alerts.length >= 1 &&
        typeof detail.result?.lastTraceId === 'string',
      detail.status,
      `get_error: ${spans.length} sample spans (one names /api/dev/throw), ${alerts.length} alert rows, a last trace id`,
    );

    // 9. the leak scan
    const needles = [
      ['the email', email],
      ['the password', password],
      ['the loopback address', '127.0.0.1'],
      ['the session cookie', cookie.split('=').slice(1).join('=')],
    ].filter(([, value]) => value);
    const leaks = needles.filter(([, value]) => seen.some((text) => text.includes(value)));
    step(
      leaks.length === 0,
      null,
      leaks.length === 0
        ? `leak scan: ${seen.length} answers hold none of the email, password, 127.0.0.1 or the session`
        : `leak scan: found ${leaks.map(([what]) => what).join(', ')}`,
    );
  } catch (error) {
    if (!(error instanceof StepFailed)) {
      log(`FAIL  ---  ${error instanceof Error ? error.message : String(error)}`);
      steps.push(false);
    }
  }
  const failed = steps.filter((ok) => !ok).length;
  log(
    failed === 0
      ? `PASS  ${steps.length} steps`
      : `FAIL  ${failed} of ${steps.length} steps did not match`,
  );
  return failed;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  return (await runProof(options)) === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
