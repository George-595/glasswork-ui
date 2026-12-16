import type { PlatformRole } from '../platform/types.ts';

/* The one place a SessionUser is built from an account ("View as").

   `role` on the result is the EFFECTIVE role: the lower role the session views as, else the
   account's real one. Everything on the server that decides who may do what reads `role`, so a
   person who is viewing as a viewer is held to exactly what a viewer may do, with no check to
   forget. The real role travels beside it as `realRole`, read only by the View-as route and by
   what tells the person they are viewing as someone else. */
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  /** The EFFECTIVE role: the lower role this session views as, else the account's own. */
  role: PlatformRole;
  /** The account's own role (View as). Absent in fixtures: then it is `role`. */
  realRole?: PlatformRole;
  /** The role in force; the same as `role`. Absent in fixtures. */
  effectiveRole?: PlatformRole;
  /** The lower role this session views as, or null. Absent in fixtures. */
  actingRole?: PlatformRole | null;
  /** `/api/files/<id>` while the user has a picture, null without one. Absent in fixtures. */
  avatarUrl?: string | null;
};

const RANK: Readonly<Record<PlatformRole, number>> = { viewer: 0, editor: 1, admin: 2 };

export const ROLE_LABELS: Readonly<Record<PlatformRole, string>> = {
  viewer: 'Viewer',
  editor: 'Editor',
  admin: 'Admin',
};

export const isPlatformRole = (value: unknown): value is PlatformRole =>
  value === 'viewer' || value === 'editor' || value === 'admin';

/** The role a person is treated as: `acting` when it is a known role strictly below `real`, else
    `real`. Never higher than the real role, whatever is stored. */
export function effectiveRole(real: PlatformRole, acting: string | null | undefined): PlatformRole {
  if (!isPlatformRole(acting)) return real;
  return RANK[acting] < RANK[real] ? acting : real;
}

/** Whether `real` may view as `target`: a known role strictly below their own. */
export const canViewAs = (
  real: string | null | undefined,
  target: unknown,
): target is PlatformRole =>
  isPlatformRole(real) && isPlatformRole(target) && RANK[target] < RANK[real];

export function toSessionUser(
  account: {
    id: string;
    name: string;
    email: string;
    role: PlatformRole;
    avatarUrl?: string | null;
  },
  storedActingRole: string | null = null,
): SessionUser {
  const effective = effectiveRole(account.role, storedActingRole);
  return {
    id: account.id,
    name: account.name,
    email: account.email,
    role: effective,
    realRole: account.role,
    effectiveRole: effective,
    // only what is really in force: a stored role that is no longer below the real one is nothing
    actingRole: effective === account.role ? null : effective,
    avatarUrl: account.avatarUrl ?? null,
  };
}
