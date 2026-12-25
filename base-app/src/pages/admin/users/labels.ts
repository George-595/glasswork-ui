import type { Role, User } from '~/core/api';
import type { BadgeVariant } from '~/core/ui';

const ROLES: readonly Role[] = ['admin', 'editor', 'viewer'];

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

const ROLE_HINT: Record<Role, string> = {
  admin: 'Manages users and settings, and sees the audit log.',
  editor: 'Works with the data. Cannot manage users.',
  viewer: 'Read-only access to the data.',
};

/** The roles as cards: each says what it can do. */
export const ROLE_OPTIONS = ROLES.map((r) => ({
  value: r,
  label: ROLE_LABEL[r],
  description: ROLE_HINT[r],
}));

export function asRole(value: string): Role {
  return ROLES.find((r) => r === value) ?? 'viewer';
}

/** Not signed in yet: until the first time, `lastActiveAt` is the time they were added. */
export const neverActive = (u: User): boolean =>
  u.status === 'invited' || u.lastActiveAt === u.createdAt;

export const STATUS_BADGE: Record<User['status'], { label: string; variant: BadgeVariant }> = {
  active: { label: 'Active', variant: 'up' },
  invited: { label: 'Invited', variant: 'info' },
  suspended: { label: 'Suspended', variant: 'down' },
};
