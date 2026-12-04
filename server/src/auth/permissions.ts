import type { Permission, Role, Section } from '../contract.js';
import { PERMISSIONS, SECTIONS } from '../contract.js';

/**
 * Role based access control.
 *
 * Two things decide what an account may do:
 *
 * 1. The **role** says which permissions exist for it at all.
 * 2. The **sections** the account holds say which parts of the panel it can
 *    reach. A permission belongs to exactly one section, so granting or
 *    revoking a section grants or revokes every permission in it.
 *
 * The owner always holds every permission and every section, including ones
 * added later, so the owner can reach every management section of the panel.
 */
const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  'co-owner': PERMISSIONS.filter((permission) => permission !== 'resources:lock'),
  ceo: [
    'server:view',
    'server:console',
    'files:view',
    'plugins:view',
    'config:view',
    'players:view',
    'minecraft:manage',
    'performance:view',
    'backups:view',
    'tasks:view',
    'network:view',
    'permissions:view',
    'permissions:manage',
    'audit:view',
    'settings:view',
  ],
  manager: [
    'server:view',
    'server:control',
    'server:console',
    'server:command',
    'files:view',
    'files:write',
    'files:delete',
    'plugins:view',
    'plugins:install',
    'config:view',
    'config:write',
    'players:view',
    'players:moderate',
    'players:op',
    'minecraft:manage',
    'performance:view',
    'backups:view',
    'backups:create',
    'backups:restore',
    'tasks:view',
    'tasks:manage',
    'network:view',
    'audit:view',
  ],
  administrator: [
    'server:view',
    'server:control',
    'server:console',
    'server:command',
    'files:view',
    'files:write',
    'files:delete',
    'plugins:view',
    'plugins:install',
    'plugins:remove',
    'config:view',
    'config:write',
    'players:view',
    'players:moderate',
    'players:op',
    'minecraft:manage',
    'performance:view',
    'backups:view',
    'backups:create',
    'tasks:view',
    'network:view',
  ],
  // Kept as an alias so accounts created before the role split keep working.
  admin: [
    'server:view',
    'server:control',
    'server:console',
    'server:command',
    'files:view',
    'files:write',
    'files:delete',
    'plugins:view',
    'plugins:install',
    'plugins:remove',
    'config:view',
    'config:write',
    'players:view',
    'players:moderate',
    'players:op',
    'minecraft:manage',
    'performance:view',
    'backups:view',
    'backups:create',
    'backups:restore',
    'tasks:view',
    'tasks:manage',
    'network:view',
    'audit:view',
  ],
  // A lower rank: recorded as staff, but no panel sections at all.
  moderator: ['players:view'],
  member: [],
};

/**
 * The sections each role reaches by default.
 *
 * A permission is only effective when its section is among these, so the
 * lower ranks hold no section and therefore no panel access.
 */
const ROLE_SECTIONS: Record<Role, readonly Section[]> = {
  owner: SECTIONS,
  'co-owner': SECTIONS.filter((section) => section !== 'settings' && section !== 'resources'),
  ceo: [
    'server',
    'console',
    'files',
    'plugins',
    'config',
    'players',
    'performance',
    'backups',
    'tasks',
    'network',
    'permissions',
    'audit',
    'settings',
  ],
  manager: [
    'server',
    'console',
    'files',
    'plugins',
    'config',
    'minecraft',
    'players',
    'performance',
    'backups',
    'tasks',
    'network',
    'audit',
  ],
  administrator: [
    'server',
    'console',
    'files',
    'plugins',
    'config',
    'minecraft',
    'players',
    'performance',
    'backups',
    'tasks',
    'network',
  ],
  admin: [
    'server',
    'console',
    'files',
    'plugins',
    'config',
    'minecraft',
    'players',
    'performance',
    'backups',
    'tasks',
    'network',
    'audit',
  ],
  moderator: [],
  member: [],
};

/**
 * The section a permission belongs to.
 *
 * The mapping is explicit, because a section is not always the first part of
 * the permission string: the console is its own section, while the console
 * permissions are named `server:console` and `server:command`.
 */
const PERMISSION_SECTIONS: Partial<Record<Permission, Section>> = {
  'server:console': 'console',
  'server:command': 'console',
};

export function sectionForPermission(permission: Permission): Section {
  const explicit = PERMISSION_SECTIONS[permission];
  if (explicit) return explicit;
  const domain = permission.split(':')[0] as Section;
  return domain;
}

export function permissionsForRole(role: Role): Permission[] {
  return [...(ROLE_PERMISSIONS[role] ?? [])];
}

export function sectionsForRole(role: Role): Section[] {
  return [...(ROLE_SECTIONS[role] ?? [])];
}

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[role] ?? []).includes(permission);
}

/**
 * The permissions an account actually holds.
 *
 * A permission counts when the role allows it and the account holds the
 * section it belongs to. The owner bypasses the section check so a later
 * section can never lock the owner out of their own panel.
 */
export function effectivePermissions(
  role: Role,
  sections: readonly Section[],
): Permission[] {
  if (role === 'owner') return [...PERMISSIONS];
  const allowed = new Set(sections);
  return PERMISSIONS.filter(
    (permission) => roleHasPermission(role, permission) && allowed.has(sectionForPermission(permission)),
  );
}

/**
 * The sections an account holds.
 *
 * An account with its own section list uses it, otherwise the role's
 * default applies. The owner always holds every section.
 */
export function effectiveSections(role: Role, accountSections: readonly Section[] | null): Section[] {
  if (role === 'owner') return [...SECTIONS];
  if (accountSections && accountSections.length > 0) {
    return accountSections.filter((section) => SECTIONS.includes(section));
  }
  return sectionsForRole(role);
}

/** Roles that a given role is allowed to assign to another user. */
export function assignableRoles(actor: Role): Role[] {
  if (actor === 'owner') {
    return ['owner', 'co-owner', 'ceo', 'manager', 'administrator', 'admin', 'moderator', 'member'];
  }
  if (actor === 'co-owner') {
    return ['co-owner', 'ceo', 'manager', 'administrator', 'admin', 'moderator', 'member'];
  }
  if (actor === 'ceo') {
    return ['manager', 'administrator', 'admin', 'moderator', 'member'];
  }
  return [];
}

/**
 * Only owners may hand out the owner role, so nobody else can escalate
 * their own account or create a peer with higher rights.
 */
export function canAssignRole(actor: Role, target: Role): boolean {
  return assignableRoles(actor).includes(target);
}

/**
 * Whether a role may sign in to the panel.
 *
 * The lower ranks are staff records without panel access, so signing in is
 * refused rather than showing an empty panel.
 */
export function roleHasPanelAccess(role: Role): boolean {
  return sectionsForRole(role).length > 0;
}
