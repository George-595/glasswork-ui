import { randomBytes } from 'node:crypto';
import type { DbClient, DbExecutor } from '../db/types.ts';
import { newId } from '../ids.ts';
import {
  createPlatformRepositories,
  type Notifier,
  noopNotifier,
  type PlatformRole,
  type RateHit,
  type RateStore,
} from '../platform/index.ts';
import { type CreateAuthError, defaultCreateError } from './errors.ts';
import { burnPasswordCheck, verifyPassword } from './passwords.ts';
import { canViewAs, ROLE_LABELS, type SessionUser, toSessionUser } from './session-user.ts';
import { sha256Hex } from './tokens.ts';
import { describeUserAgent } from './user-agent.ts';

/* Sign-in, sessions and sign-out.
   - A session is a random 32-byte token in an httpOnly cookie; the database stores only its
     SHA-256, with an expiry, the browser and address it was made from, and when it was last seen
     (written at most once a minute per session). Sign-out sets revoked_at; the row stays until it
     expires.
   - ONE sign-in path, whatever proves the person. `login` (a password) and
     `loginWithVerifiedEmail` (an email an external provider has verified) both run `signIn`:
       1. three counted limits (this email from this address, this address, this email from
          anywhere), taken BEFORE the transaction opens, through the `RateStore` (a hit goes
          through the root client, never the caller's `tx`, so a rolled-back sign-in keeps its
          count);
       2. the gate: the account must be active and the app's `signInGate` must allow it; the gate
          and the status are read again inside the transaction, through its `tx`;
       3. the password is checked (scrypt, outside any transaction; an unknown or refused account
          costs the same work), or, for a verified email, nothing: the provider did that;
       4. one transaction: the session, and a notice when the browser and system are new;
       5. audit lines for every outcome.
     A good sign-in gives back its count on the wider limits and clears its pair.
   - `proven: true` (the provider verified this email) skips the email-wide limit only. The pair
     and address limits still apply. Wrong passwords from strangers count against the email-wide
     limit; they must not lock the owner out of external sign-in.
   - Refusals. `login`: 'invalid_credentials' ("Email or password is incorrect.") for unknown,
     refused or wrong; 'too_many_attempts' when limited. `loginWithVerifiedEmail`:
     'sign_in_refused' for unknown, gated and limited alike, and every outcome, success included,
     takes at least `verifiedMinMs`, so speed does not tell a known address from an unknown one.
   - "View as": an admin may view as an editor or a viewer and an editor as a viewer. The session
     stores the role (`acting_role`); `authenticate` returns the person with `role` = the
     effective role (never above the real one). Starting and ending it are audited
     (`view_as.start`, `view_as.end`) under the REAL person's id; sign-out ends it. With
     `sessions.pinnedColumn`, a session whose column is non-null (pinned to a shared device) can
     never go back to the person's own role. */
export interface AuthOptions {
  sessionTtlHours: number;
  /** Where sign-in attempts are counted (`memoryRateStore`, or `databaseRateStore` to share one
      budget across instances). */
  limits: RateStore;
  /** Failed attempts allowed per window for one email from one address; the address alone gets
      five times it and the email alone ten times it. Default 10. */
  maxFailures?: number;
  /** Default 15 minutes. */
  windowMs?: number;
  /** The least time `loginWithVerifiedEmail` takes, whatever happens. Default 300. */
  verifiedMinMs?: number;
  notifier?: Notifier;
  /** Told, after the change is saved, that a session now views as another role. */
  onViewAs?(sessionId: string, role: PlatformRole, acting: PlatformRole | null): void;
  /** The app's own rule for who may sign in, beyond "active". Called before the password is
      checked (outside a transaction) and again inside the sign-in transaction with its `tx`. */
  signInGate?(user: SessionUser, tx?: DbExecutor): Promise<boolean>;
  sessions?: {
    /** A column of `sessions` the app added: non-null pins the session's role cap. */
    pinnedColumn?: string;
  };
  sleep?(ms: number): Promise<void>;
  now?: () => Date;
  /** Builds what is thrown. Default `AuthError`. */
  createError?: CreateAuthError;
}

/* How many of a person's latest sessions a new sign-in is compared with. */
const NEW_DEVICE_WINDOW = 10;

/* A session's last_seen_at is refreshed at most this often, so reads do not write. */
const TOUCH_INTERVAL_MS = 60_000;

const COLUMN_NAME = /^[a-z_][a-z0-9_]*$/;

export interface SignedIn {
  user: SessionUser;
  token: string;
  maxAgeSec: number;
}

type Proof = { by: 'password'; password: string } | { by: 'email'; proven: boolean };

export function createAuthService(db: DbClient, opts: AuthOptions) {
  const repos = createPlatformRepositories(db);
  const now = opts.now ?? (() => new Date());
  const notifier = opts.notifier ?? noopNotifier;
  const maxFailures = opts.maxFailures ?? 10;
  const windowMs = opts.windowMs ?? 15 * 60_000;
  const verifiedMinMs = opts.verifiedMinMs ?? 300;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const create = opts.createError ?? defaultCreateError;
  const pinnedColumn = opts.sessions?.pinnedColumn;
  if (pinnedColumn !== undefined && !COLUMN_NAME.test(pinnedColumn)) {
    throw new Error(`sessions.pinnedColumn must be a plain column name, got "${pinnedColumn}"`);
  }

  const audit = (
    actor: string,
    actorUserId: string | null,
    action: 'login' | 'logout',
    target: string,
    ip: string,
    ok: boolean,
  ) =>
    repos.audit.insert({
      id: newId(),
      at: now().toISOString(),
      actorUserId,
      // the columns are VARCHAR(200) / VARCHAR(254): an over-long email must not 500 the login
      actor: actor.slice(0, 200),
      action,
      target: target.slice(0, 254),
      ip,
      outcome: ok ? 'success' : 'failure',
    });

  /* Opens a session for a user, in the caller's transaction: the token to set in the cookie. */
  const startSession = async (
    tx: DbExecutor,
    user: SessionUser,
    ip: string,
    userAgent: string | undefined,
  ): Promise<SignedIn> => {
    const r = createPlatformRepositories(tx);
    const token = randomBytes(32).toString('base64url');
    const created = now();
    const maxAgeSec = Math.round(opts.sessionTtlHours * 3600);
    await r.sessions.insert({
      id: newId(),
      tokenHash: sha256Hex(token),
      userId: user.id,
      userAgent: userAgent ?? null,
      ip,
      createdAt: created,
      expiresAt: new Date(created.getTime() + maxAgeSec * 1000),
    });
    await r.users.touchLastActive(user.id, created);
    return { user, token, maxAgeSec };
  };

  const refusalFor = (proof: Proof): Error =>
    proof.by === 'email'
      ? create(
          'invalid_credentials',
          'sign_in_refused',
          "This account can't sign in here. Ask an admin for an invitation.",
        )
      : create('invalid_credentials', 'invalid_credentials', 'Email or password is incorrect.');

  /* The one sign-in path (see the header). */
  const signIn = async (
    emailRaw: string,
    ip: string,
    userAgent: string | undefined,
    proof: Proof,
  ): Promise<SignedIn> => {
    const email = emailRaw.trim().toLowerCase();

    /* Three limits, so a stranger cannot cheaply lock the real admin out: this email from this
       address (tight), this address (an office or proxy serves many people), and this email from
       anywhere (distributed guessing). A proven email skips the last one. */
    const pairKey = `${email}|${ip}`;
    const counted: { name: string; key: string; max: number }[] = [
      { name: 'signin.pair', key: pairKey, max: maxFailures },
      { name: 'signin.ip', key: ip, max: maxFailures * 5 },
    ];
    if (!(proof.by === 'email' && proof.proven)) {
      counted.push({ name: 'signin.email', key: email, max: maxFailures * 10 });
    }
    const taken: RateHit[] = [];
    for (const { name, key, max } of counted) {
      const hit = await opts.limits.hit(name, key, max, windowMs);
      if (!hit) {
        // a refused sign-in leaves no count behind on the limits it did pass
        for (const t of taken) await t.undo();
        throw proof.by === 'email'
          ? refusalFor(proof)
          : create(
              'rate_limited',
              'too_many_attempts',
              'Too many failed sign-ins. Try again in a few minutes.',
            );
      }
      taken.push(hit);
    }

    const found = await repos.users.findCredentialsByEmail(email);
    const asUser = found ? toSessionUser(found.user) : null;
    const allowed =
      found !== null &&
      asUser !== null &&
      found.user.status === 'active' &&
      (opts.signInGate ? await opts.signInGate(asUser) : true);

    let ok = false;
    if (proof.by === 'password') {
      if (allowed && found?.passwordHash) {
        ok = await verifyPassword(proof.password, found.passwordHash);
      } else {
        // the same work as a real check, so a missing account takes as long as a wrong password
        await burnPasswordCheck(proof.password);
      }
    } else {
      ok = allowed;
    }
    if (!found || !asUser || !ok) {
      await audit(found?.user.name ?? email, found?.user.id ?? null, 'login', email, ip, false);
      throw refusalFor(proof);
    }

    // a fresh sign-in is never viewing as anyone
    const refused = refusalFor(proof);
    let signedIn: SignedIn;
    try {
      signedIn = await db.transaction(async (tx) => {
        // the status and the gate again, through this transaction: a suspension that landed
        // since the first look wins
        const fresh = await createPlatformRepositories(tx).users.findById(found.user.id);
        if (
          fresh?.status !== 'active' ||
          (opts.signInGate && !(await opts.signInGate(toSessionUser(fresh), tx)))
        ) {
          throw refused;
        }
        // judged against the sessions that existed BEFORE this one
        const seen = await createPlatformRepositories(tx).sessions.recentUserAgents(
          asUser.id,
          NEW_DEVICE_WINDOW,
        );
        const opened = await startSession(tx, asUser, ip, userAgent);
        const device = describeUserAgent(userAgent);
        if (seen.length > 0 && !seen.some((ua) => describeUserAgent(ua) === device)) {
          await notifier.notify(tx, {
            userId: asUser.id,
            kind: 'security',
            title: `New sign-in on ${device}`,
            body: 'If this was not you, change your password and sign out your other sessions.',
            link: '/account',
          });
        }
        return opened;
      });
    } catch (err) {
      if (err === refused) {
        await audit(found.user.name, found.user.id, 'login', email, ip, false);
      }
      throw err;
    }

    // A good sign-in clears this pair, and takes back its own attempt from the wider limits.
    await opts.limits.clear('signin.pair', pairKey);
    for (const t of taken.slice(1)) await t.undo();
    await audit(found.user.name, found.user.id, 'login', email, ip, true);
    return signedIn;
  };

  return {
    startSession,

    /** Signs in with a password. */
    async login(
      emailRaw: string,
      password: string,
      ip: string,
      userAgent?: string,
    ): Promise<SignedIn> {
      return signIn(emailRaw, ip, userAgent, { by: 'password', password });
    },

    /** Signs in an email that something else has proved (an external provider). The same path
        as `login`: counted, gated, noticed, audited. `proven` says the provider verified the
        email itself, which skips the email-wide limit (and only that one). Every outcome takes
        at least `verifiedMinMs`. */
    async loginWithVerifiedEmail(
      emailRaw: string,
      ip: string,
      userAgent: string | undefined,
      { proven }: { proven: boolean },
    ): Promise<SignedIn> {
      const began = now().getTime();
      try {
        return await signIn(emailRaw, ip, userAgent, { by: 'email', proven });
      } finally {
        const spent = now().getTime() - began;
        if (spent < verifiedMinMs) await sleep(verifiedMinMs - spent);
      }
    },

    /** The user behind a session token, or null when missing, unknown or expired. */
    async authenticate(token: string | undefined): Promise<SessionUser | null> {
      if (!token || token.length > 200) return null;
      const session = await repos.sessions.find(sha256Hex(token));
      if (!session) return null;
      const at = now();
      if (session.revokedAt !== null || session.expiresAt <= at.toISOString()) return null;
      const user = await repos.users.findById(session.userId);
      if (user?.status !== 'active') return null;
      if (at.getTime() - Date.parse(session.lastSeenAt) >= TOUCH_INTERVAL_MS) {
        await repos.sessions.touch(session.id, at, new Date(at.getTime() - TOUCH_INTERVAL_MS));
      }
      return toSessionUser(user, session.actingRole);
    },

    /** This session views as `role` (a role strictly below the person's REAL role), or, with
        null, goes back to its own. The one place the real role is read. 403 `forbidden_role` for
        a role that is not below it, and for going back on a pinned session. Returns the person as
        the session now sees them. Audited under the real person's id: `view_as.start` with the
        role, and `view_as.end` when it stops (a change from one role to another writes both). */
    async viewAs(
      token: string | undefined,
      actor: SessionUser,
      role: unknown,
      ip: string,
    ): Promise<SessionUser> {
      const real = actor.realRole ?? actor.role;
      if (role !== null && !canViewAs(real, role)) {
        throw create(
          'forbidden',
          'forbidden_role',
          'You can only view the app as a role below your own.',
          'role',
        );
      }
      if (!token || token.length > 200) {
        throw create('forbidden', 'unauthenticated', 'Sign in to use this.');
      }
      const tokenHash = sha256Hex(token);
      const target: PlatformRole | null = role;
      const before = actor.actingRole ?? null;
      const at = now();
      const changed = await db.transaction(async (tx) => {
        const r = createPlatformRepositories(tx);
        if (pinnedColumn !== undefined && target === null && before !== null) {
          const [row] = await tx.query<{ pinned: unknown }>(
            `SELECT ${pinnedColumn} AS pinned FROM sessions WHERE token_hash = ? AND revoked_at IS NULL`,
            [tokenHash],
          );
          if (row && row.pinned !== null && row.pinned !== undefined) {
            throw create(
              'forbidden',
              'forbidden_role',
              'This device keeps its role. It cannot go back to your own.',
              'role',
            );
          }
        }
        const live = await r.sessions.setActingRole(tokenHash, target, at);
        if (!live) throw create('forbidden', 'unauthenticated', 'Sign in to use this.');
        if (before === target) return false;
        const event = (action: 'view_as.start' | 'view_as.end', text: string, detail: object) =>
          r.audit.insert({
            id: newId(),
            at: at.toISOString(),
            actorUserId: actor.id,
            actor: actor.name.slice(0, 200),
            action,
            target: `${actor.email} ${text}`.slice(0, 254),
            ip,
            outcome: 'success',
            detail: JSON.stringify({ realRole: real, ...detail }),
          });
        if (before) {
          await event('view_as.end', `stopped viewing as ${ROLE_LABELS[before]}`, {
            actingRole: before,
          });
        }
        if (target) {
          await event('view_as.start', `viewing as ${ROLE_LABELS[target]}`, { actingRole: target });
        }
        return true;
      });
      const next = toSessionUser(
        {
          id: actor.id,
          name: actor.name,
          email: actor.email,
          role: real,
          avatarUrl: actor.avatarUrl ?? null,
        },
        target,
      );
      if (changed) {
        const session = await repos.sessions.find(tokenHash);
        if (session) opts.onViewAs?.(session.id, next.role, next.actingRole ?? null);
      }
      return next;
    },

    /** Ends the session. Signing out also ends "View as" (the row keeps no acting role), and says
        so in the audit log when it was on. */
    async logout(token: string | undefined, actor: SessionUser | null, ip: string): Promise<void> {
      if (token) await repos.sessions.revoke(sha256Hex(token), now());
      if (actor?.actingRole) {
        await repos.audit.insert({
          id: newId(),
          at: now().toISOString(),
          actorUserId: actor.id,
          actor: actor.name.slice(0, 200),
          action: 'view_as.end',
          target:
            `${actor.email} signed out while viewing as ${ROLE_LABELS[actor.actingRole]}`.slice(
              0,
              254,
            ),
          ip,
          outcome: 'success',
          detail: JSON.stringify({ realRole: actor.realRole, actingRole: actor.actingRole }),
        });
      }
      if (actor) await audit(actor.name, actor.id, 'logout', actor.email, ip, true);
    },

    async sweepExpired(): Promise<number> {
      return repos.sessions.deleteExpired(now());
    },
  };
}
export type AuthService = ReturnType<typeof createAuthService>;
