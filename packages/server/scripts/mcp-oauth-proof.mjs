#!/usr/bin/env node
/* The MCP sign-in, proved against a running app with the dev client (docs/AGENT-ACCESS.md).

   It does what an agent and the person behind it do, and nothing else: finds the sign-in from the
   401, signs the person in, approves on the consent calls, exchanges the code with PKCE, lists
   tools, reads, is refused a write, is granted it, writes, reads the audit and is cut off by a
   revoke. One line per step with the HTTP status; the exit code is 0 only if every step matched.
   It never prints a token, a password or a code.

     PROOF_PASSWORD='...' glassyard-mcp-proof --base http://127.0.0.1:3000 --email me@example.test \
       --read list_notes --write rename_note --write-input '{"id":"n1","title":"Proof"}' \
       [--client-id glassyard-mcp-proof] [--enable] [--cap admin] [--origin http://127.0.0.1:3000]

   The app must run with the dev client switched on (`devClient`, refused in production) and
   with a test user; run it against a local server with test data, never against production.
   Plain Node 24, no dependency. */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const DEFAULT_CLIENT_ID = 'glassyard-mcp-proof';

export const USAGE = `glassyard-mcp-proof: prove the MCP sign-in and a granted write against a running app.

  --base <url>           the app's origin, e.g. http://127.0.0.1:3000 (required)
  --email <email>        a test user's email (required)
  --password <password>  that user's password (required; or the PROOF_PASSWORD environment variable)
  --read <action>        a read action to call (required)
  --write <action>       a write action to call, refused first and then granted (required)
  --write-input <json>   the write's input, JSON (default {})
  --read-input <json>    the read's input, JSON (default {})
  --client-id <id>       the pre-registered client (default ${DEFAULT_CLIENT_ID})
  --origin <url>         the Origin the page calls send (default: --base)
  --enable               first switch agent access on (the user must be an admin)
  --allow-remote-base    allow a --base that is not this machine (127.0.0.1, [::1] or localhost); https only
  --cap <role>           call set_agent_role_cap for the connection before listing tools
  --help                 this text
`;

const VALUE_FLAGS = [
  'base',
  'email',
  'password',
  'read',
  'write',
  'write-input',
  'read-input',
  'client-id',
  'origin',
  'cap',
];
const BOOLEAN_FLAGS = ['enable', 'help', 'allow-remote-base'];
const LOOPBACK_HOSTS = ['127.0.0.1', '[::1]', 'localhost'];

/** Arguments to options, or an Error that says what is wrong. */
export function parseArgs(argv, env = {}) {
  const out = { clientId: DEFAULT_CLIENT_ID, enable: false, help: false, allowRemoteBase: false };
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
    out[name.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value;
  }
  if (out.help) return out;
  out.password ??= env.PROOF_PASSWORD;
  for (const need of ['base', 'email', 'password', 'read', 'write']) {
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
  /* the proof signs a test user in with a password: refuse anything but this machine unless asked */
  if (!LOOPBACK_HOSTS.includes(base.hostname) && !out.allowRemoteBase)
    throw new Error(
      '--base must be this machine (127.0.0.1, [::1] or localhost); pass --allow-remote-base to override',
    );
  if (!LOOPBACK_HOSTS.includes(base.hostname) && base.protocol !== 'https:')
    throw new Error('--base must be https: when it is not this machine');
  out.base = base.origin;
  out.origin ??= out.base;
  for (const key of ['writeInput', 'readInput']) {
    out[key] = parseJson(out[key] ?? '{}', `--${key === 'writeInput' ? 'write' : 'read'}-input`);
  }
  return out;
}

function parseJson(text, flag) {
  try {
    const value = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('not an object');
    return value;
  } catch {
    throw new Error(`${flag} must be a JSON object`);
  }
}

class StepFailed extends Error {}

/** Runs the proof; resolves with the number of failed steps (0 = the whole flow matched). */
export async function runProof(options, { fetch: fetchImpl = fetch, log = console.log } = {}) {
  const { base, origin, clientId } = options;
  const steps = [];
  const step = (ok, status, text) => {
    steps.push(ok);
    log(`${ok ? 'ok  ' : 'FAIL'} ${status === null ? '---' : String(status).padStart(3)}  ${text}`);
    if (!ok) throw new StepFailed(text);
  };
  const request = async (method, path, { headers = {}, body, redirect = 'manual' } = {}) => {
    const res = await fetchImpl(new URL(path, base), { method, headers, body, redirect });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON: the step that needed it fails */
    }
    return { status: res.status, headers: res.headers, text, json };
  };
  const mcp = (token, method, params = {}) =>
    request('POST', '/api/mcp', {
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  let cookie = '';
  /* what the app's own pages send: the session cookie and the app's Origin */
  const page = (method, path, body) =>
    request(method, path, {
      headers: { 'content-type': 'application/json', origin, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const action = (name, input = {}) =>
    page('POST', `/api/actions/${encodeURIComponent(name)}`, { input });

  let listener = null;
  try {
    // sign the person in (and, with --enable, switch agent access on first)
    const login = await request('POST', '/api/auth/login', {
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ email: options.email, password: options.password }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    step(
      login.status === 200 && cookie !== '',
      login.status,
      'sign in as the test user (POST /api/auth/login)',
    );
    if (options.enable) {
      const on = await page('PUT', '/api/settings', { 'agents.enabled': true });
      step(
        on.status === 200,
        on.status,
        'switch agent access on (PUT /api/settings, agents.enabled)',
      );
    }

    // 1. no token: the challenge names the resource metadata
    const bare = await mcp(null, 'tools/list');
    const challenge = bare.headers.get('www-authenticate') ?? '';
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    step(
      bare.status === 401 && Boolean(metadataUrl),
      bare.status,
      'POST /api/mcp without a token: 401 and a challenge naming the resource metadata',
    );

    // 2. the two metadata documents
    const resourceDoc = await request(
      'GET',
      metadataUrl ?? '/.well-known/oauth-protected-resource',
    );
    const resource = resourceDoc.json?.resource;
    const issuer = resourceDoc.json?.authorization_servers?.[0];
    step(
      resourceDoc.status === 200 && Boolean(resource) && Boolean(issuer),
      resourceDoc.status,
      'protected resource metadata (RFC 9728)',
    );
    const serverDoc = await request(
      'GET',
      `${issuer.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`,
    );
    const authorizeEndpoint = serverDoc.json?.authorization_endpoint;
    const tokenEndpoint = serverDoc.json?.token_endpoint;
    step(
      serverDoc.status === 200 &&
        Boolean(authorizeEndpoint) &&
        Boolean(tokenEndpoint) &&
        serverDoc.json?.code_challenge_methods_supported?.includes('S256'),
      serverDoc.status,
      'authorization server metadata (RFC 8414): authorize and token endpoints, PKCE S256',
    );

    // 3. open /oauth/authorize with PKCE, the dev client and a loopback callback it listens on
    const received = new Promise((resolve) => {
      listener = createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('You can close this.');
        resolve(new URL(req.url ?? '/', 'http://127.0.0.1').searchParams);
      });
    });
    await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const redirectUri = `http://127.0.0.1:${listener.address().port}/callback`;
    const verifier = randomBytes(32).toString('base64url');
    const challengeValue = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(8).toString('hex');
    const authorize = new URL(authorizeEndpoint);
    for (const [k, v] of Object.entries({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challengeValue,
      code_challenge_method: 'S256',
      state,
      resource,
    })) {
      authorize.searchParams.set(k, v);
    }
    const start = await request('GET', authorize.href);
    const consent = new URL(start.headers.get('location') ?? '', base);
    const requestId = consent.searchParams.get('req');
    step(
      start.status === 302 && Boolean(requestId),
      start.status,
      `GET /oauth/authorize as ${clientId}: redirected to the consent page with a request id`,
    );

    // 4. the person reads and approves, through the consent page's own calls
    const read = await action('read_agent_request', { requestId });
    step(
      read.status === 200 && Boolean(read.json?.result?.request?.clientName),
      read.status,
      `read_agent_request: "${read.json?.result?.request?.clientName ?? '?'}" asks to connect`,
    );
    const approve = await action('approve_agent_request', { requestId });
    const redirectTo = approve.json?.result?.redirectTo;
    step(
      approve.status === 200 &&
        typeof redirectTo === 'string' &&
        /* follow only our own loopback callback, never a URL the server picked */
        redirectTo.startsWith(`${redirectUri}?`),
      approve.status,
      'approve_agent_request: the app sends the person back to the client',
    );

    // 5. the browser follows it to the client's loopback listener
    await fetchImpl(redirectTo, { redirect: 'manual' }).then((r) => r.text());
    const back = await received;
    step(
      back.get('state') === state && Boolean(back.get('code')) && back.get('iss') === issuer,
      null,
      'callback carries the same state, a code and the issuer (RFC 9207)',
    );

    // 6. exchange the code
    const tokenRes = await request('POST', tokenEndpoint, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: back.get('code'),
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource,
      }).toString(),
    });
    const access = tokenRes.json?.access_token;
    step(
      tokenRes.status === 200 && Boolean(access) && Boolean(tokenRes.json?.refresh_token),
      tokenRes.status,
      'POST /oauth/token: access and refresh tokens (PKCE)',
    );

    const connections = await action('list_agent_connections');
    const connection = (connections.json?.result?.connections ?? []).find(
      (c) => c.clientId === clientId,
    );
    step(
      connections.status === 200 && Boolean(connection),
      connections.status,
      'list_agent_connections: the new connection is there',
    );
    const connectionId = connection?.id;

    if (options.cap) {
      const cap = await action('set_agent_role_cap', { connectionId, roleCap: options.cap });
      step(cap.status === 200, cap.status, `set_agent_role_cap: ${options.cap}`);
    }

    // 7. tools/list, a read, a refused write
    const listed = await mcp(access, 'tools/list');
    const tools = listed.json?.result?.tools ?? [];
    const names = tools.map((t) => t.name);
    step(
      listed.status === 200 && names.includes(options.read) && names.includes(options.write),
      listed.status,
      `tools/list: ${names.length} tools, including ${options.read} and ${options.write}`,
    );
    const readCall = await mcp(access, 'tools/call', {
      name: options.read,
      arguments: options.readInput,
    });
    step(
      readCall.status === 200 && readCall.json?.result && !readCall.json.result.isError,
      readCall.status,
      `tools/call ${options.read}: ran`,
    );
    const refused = await mcp(access, 'tools/call', {
      name: options.write,
      arguments: options.writeInput,
    });
    step(
      refused.status === 200 &&
        refused.json?.result?.isError === true &&
        /not allowed yet/i.test(JSON.stringify(refused.json.result.content)),
      refused.status,
      `tools/call ${options.write} before a grant: refused as "not allowed yet"`,
    );

    // 8. the person grants it; the write runs
    const grant = await action('grant_agent_write', { connectionId, action: options.write });
    step(
      grant.status === 200,
      grant.status,
      `grant_agent_write: ${options.write} for this connection`,
    );
    const wrote = await mcp(access, 'tools/call', {
      name: options.write,
      arguments: options.writeInput,
    });
    step(
      wrote.status === 200 && wrote.json?.result && !wrote.json.result.isError,
      wrote.status,
      `tools/call ${options.write} after the grant: ran`,
    );

    // 9. the audit shows it (action, outcome and code only)
    const audit = await action('list_agent_audit');
    const rows = (audit.json?.result?.entries ?? []).filter((e) => e.connectionId === connectionId);
    for (const row of rows)
      log(
        `      audit  ${row.action}  ${row.effect}  ${row.outcome}${row.code ? `  ${row.code}` : ''}`,
      );
    step(
      audit.status === 200 &&
        rows.some((r) => r.action === options.write && r.outcome === 'ok') &&
        rows.some((r) => r.action === options.write && r.outcome === 'refused'),
      audit.status,
      `list_agent_audit: ${rows.length} rows for this connection, the refused and the granted write among them`,
    );

    // 10. revoke: the same token now gets 401
    const revoke = await action('revoke_agent_connection', { connectionId });
    step(revoke.status === 200, revoke.status, 'revoke_agent_connection');
    const after = await mcp(access, 'tools/list');
    step(
      after.status === 401 &&
        /resource_metadata=/.test(after.headers.get('www-authenticate') ?? ''),
      after.status,
      'POST /api/mcp with the revoked token: 401 and the challenge',
    );
  } catch (error) {
    if (!(error instanceof StepFailed)) {
      log(`FAIL  ---  ${error instanceof Error ? error.message : String(error)}`);
      steps.push(false);
    }
  } finally {
    listener?.closeAllConnections?.();
    listener?.close();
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
