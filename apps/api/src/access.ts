import type { AccessGrantId, LegalEntityId } from '@bi/core';
import {
  type AccessGrant,
  type AccessRoles,
  type Department,
  type GrantPlace,
  type UnitPlace,
  grantIsAtGroup,
  grantReachesCompany,
  grantReachesUnit,
  isRoleId,
} from '@bi/org';

/**
 * Who may do what (ADR 0026). The one place that lists every permission
 * and every role.
 *
 * A grant, held in `org`, says that a user holds a role at a place. This
 * file says what a role is: a list of permissions. `http/route-access.ts`
 * says which permission each route asks, and where.
 *
 * The lists live here and not in the org module for the reason the
 * presets do (`modules.ts`): a role names what it may do in modules that
 * depend on org.
 *
 * Checked at import time; a list that breaks its own rules throws, so
 * the process refuses to boot.
 */

/**
 * The kinds of data a permission can expose. The frontend's categories
 * (`DATA_CATEGORIES` in apps/web/src/core/access/types.ts), by the same
 * names, because a role's categories are copied from its template there.
 */
export const DATA_CATEGORIES = [
  'financial',
  'hr',
  'guest-personal',
  'guest-sensitive',
  'security-incident',
  'supplier-terms',
  'operational',
] as const;
export type DataCategory = (typeof DATA_CATEGORIES)[number];

type PermissionDefinition = {
  /**
   * The kind of data the routes behind this permission return, or
   * `null` when they return none worth naming. A role may hold the
   * permission only if it may see this kind of data.
   */
  readonly data: DataCategory | null;
  /** What it allows, in a sentence. For whoever reads this file. */
  readonly allows: string;
};

/**
 * Every permission. A route asks exactly one (`http/route-access.ts`).
 *
 * The names are `<area>.<what>`. An area is a part of the system as a
 * person at work would cut it, not a module and not a screen: several
 * screens share one route and one screen calls several.
 */
export const PERMISSIONS = {
  // The organisation as a whole. Asked at the group.
  'access.manage': {
    data: 'hr',
    allows: 'List users with what they hold, hand out and take back roles, name a user.',
  },
  'organization.manage': {
    data: 'operational',
    allows: 'Create and change companies and venues, and switch a venue’s modules.',
  },
  'staff.manage': {
    data: 'hr',
    allows: 'Read staff records, add and change staff, set PINs.',
  },
  'ledger.read': {
    data: 'financial',
    allows: 'Read the ledger and what it is built from: accounts, transactions, periods, parties.',
  },
  'ledger.manage': {
    data: 'financial',
    allows: 'Post and reverse entries by hand, and change the ledger’s setup.',
  },

  // Figures. Asked at a venue, or anywhere with the answer cut to what is reached.
  'figures.read': {
    data: 'financial',
    allows:
      'Read revenue and what was sold: the overview, a venue’s trading day and article sales.',
  },

  // Who did something. Asked anywhere: a user is the organisation's, not a venue's.
  'users.names': {
    data: 'operational',
    allows: 'Read each user’s id and name, to say who made a change.',
  },

  // A venue, whatever it does.
  'unit.open': {
    data: null,
    allows: 'See the venue in the organisation tree, and which of its modules are on.',
  },
  'staff.read': {
    data: 'hr',
    allows:
      'Read the venue’s staff: names, the venues they work at, their staff permissions, whether an OIB is on record. Not the OIB, not a PIN.',
  },
  'staff.names': {
    data: 'operational',
    allows: 'List the names of the people who work at the venue.',
  },
  'staff.self': {
    data: 'operational',
    allows: 'Act at the venue as the staff member one is linked to, without a PIN.',
  },
  'staff.identify': {
    data: 'operational',
    allows: 'Let a staff member log in and out at the venue with their PIN.',
  },

  // What a venue sells.
  'catalog.read': { data: 'operational', allows: 'Read the venue’s articles and prices.' },
  'catalog.manage': { data: 'operational', allows: 'Change the venue’s articles and prices.' },

  // The till.
  'till.registers': {
    data: 'operational',
    allows: 'List the venue’s registers, to choose where a payment is taken.',
  },
  'till.receipt.open': {
    data: 'operational',
    allows: 'Open one receipt by its id, as it is handed to a guest.',
  },
  'till.operate': {
    data: 'financial',
    allows:
      'Work a register: shifts, sales, cancellations, cash in and out, and the lists and totals of them.',
  },
  'till.setup': {
    data: 'financial',
    allows: 'Set the till’s accounts and attach, number and retire registers.',
  },

  // Tables.
  'tables.serve': {
    data: 'operational',
    allows: 'See the floor and what is on each table, add to a tab, take off it and charge it.',
  },
  'tables.setup': { data: 'operational', allows: 'Change the venue’s areas and tables.' },

  // Rooms and guests.
  'accommodation.setup': {
    data: 'operational',
    allows: 'Change room types, rooms, rate plans and what a bill is worked out from.',
  },
  'reception.read': {
    data: 'guest-personal',
    allows: 'Read reservations, the front desk, the rooms with who is in them, and guests’ bills.',
  },
  'reception.write': {
    data: 'guest-personal',
    allows:
      'Take and change reservations, check guests in and out, change a room’s state, charge, take payment.',
  },
  'housekeeping.read': {
    data: 'operational',
    allows: 'Read the cleaning board. It carries no guest’s name.',
  },
  'housekeeping.write': {
    data: 'operational',
    allows: 'Assign a clean and record that it was started, finished and inspected.',
  },
  'exceptions.read': {
    data: 'operational',
    allows:
      'Read what in the records of the venues one reaches needs attention: the group’s exceptions. No guest’s name is in it.',
  },
  'housekeeping.mine': {
    data: 'operational',
    allows:
      'Read the rooms given to the staff member one’s sign-in is linked to, start them and say they are cleaned.',
  },

  // The minibar (ADR 0025, "The minibar, from the housekeeper's
  // phone"). Room numbers and items: no guest, bill or amount.
  'minibar.record': {
    data: 'operational',
    allows: 'Read the rooms whose guest leaves today and record what was used of a minibar.',
  },

  // Lost and found (ADR 0024, "Lost and found"; ADR 0026, amendment of
  // 2026-12-23). Whoever finds a thing says so and is told no stay.
  'found-items.report': {
    data: 'operational',
    allows: 'Say that something was found, and where it is kept.',
  },
  // One permission for reading and ending: who answers the phone gives
  // the thing back. An item names the stay that last left its room, and
  // its ending can name who collected it, so it is guest data.
  'found-items.manage': {
    data: 'guest-personal',
    allows:
      'Read the lost and found with the stay each item names, correct an item, and say that it was returned, handed over or disposed of.',
  },

  // tasks (ADR 0028, decision 6). A task carries a room's number and a
  // line of words, never a guest's name by the system's own doing.
  'tasks.read': {
    data: 'operational',
    allows: 'Read every task of the venue and the kinds of request it offers.',
  },
  'tasks.write': {
    data: 'operational',
    allows:
      'Add a task, give it to someone, start, finish, reopen and cancel any task of the venue.',
  },
  // The reception picks from the venue's list and does not change it
  // (decided with the user, 2026-12-21).
  'tasks.setup': {
    data: 'operational',
    allows: 'Change the venue’s kinds of request: add one, change one, switch one off and back on.',
  },
  'tasks.mine': {
    data: 'operational',
    allows:
      'Read the tasks given to the staff member one’s sign-in is linked to and the untaken ones of one’s departments, start them and say they are done.',
  },
  // Apart from `tasks.write`, because the people who find faults are
  // the ones who manage no tasks (ADR 0028, "Faults").
  'faults.report': {
    data: 'operational',
    allows: 'Say that something is broken: a task for the maintenance department.',
  },

  // Handover notes (ADR 0028, "Handover notes"). A note belongs to a
  // department. The three routes ask `handover.use`; how far the caller
  // reads is `handoverReach` below.
  'handover.use': {
    data: 'operational',
    allows:
      'Read the handover notes of the departments one works in, write one for them, and mark one as read.',
  },
  // Asked by no route: it widens what `handover.use` reaches. The
  // reception's notes are among every department's, and they name
  // guests, so a role that may see no guest data cannot hold it.
  'handover.all': {
    data: 'guest-personal',
    allows: 'The same for every department of the venue.',
  },
} as const satisfies Record<string, PermissionDefinition>;

export type Permission = keyof typeof PERMISSIONS;

const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

type RoleDefinitionOf<P extends string> = {
  /**
   * The kinds of data the role may see: the `categories` of its template
   * in apps/web/src/core/access/roles.ts. `'*'` is every kind.
   */
  readonly data: readonly DataCategory[] | '*';
  /** What the role may do. `'*'` is everything, including what is added later. */
  readonly permissions: readonly P[] | '*';
};
type RoleDefinition = RoleDefinitionOf<Permission>;

/** Everything that is asked at a venue: what the person who runs the venue may do there. */
const RUNS_A_VENUE: readonly Permission[] = [
  'unit.open',
  'staff.self',
  'staff.read',
  'staff.names',
  'staff.identify',
  'figures.read',
  'catalog.read',
  'catalog.manage',
  'till.registers',
  'till.receipt.open',
  'till.operate',
  'till.setup',
  'tables.serve',
  'tables.setup',
  'accommodation.setup',
  'reception.read',
  'reception.write',
  'housekeeping.read',
  'housekeeping.write',
  'housekeeping.mine',
  'minibar.record',
  'found-items.report',
  'found-items.manage',
  'exceptions.read',
  'tasks.read',
  'tasks.write',
  'tasks.setup',
  'tasks.mine',
  'faults.report',
  'handover.use',
  'handover.all',
];

const manager: RoleDefinition = { data: '*', permissions: [...RUNS_A_VENUE, 'users.names'] };

/**
 * Every role. The ids are the frontend's (`ROLE_TEMPLATES` in
 * apps/web/src/core/access/roles.ts), so a grant read from this server
 * is understood by the screens' own rules. `till-device` and
 * `maintenance` are the two the frontend does not have (ADR 0026,
 * decision 2 and its amendment of 2026-12-18).
 *
 * A role holds what its connected screens need and nothing more. When a
 * screen arrives, the roles that open it gain what it calls, here, in
 * the same change. The frontend's `employee`, `kitchen`, `door` and
 * `promoter` are absent because no screen of theirs is connected.
 *
 * The place a role is held at decides how far it reaches; the role
 * decides what. A manager's role held at the group still does not
 * manage the organisation: it holds none of the permissions asked at
 * the group.
 */
export const ROLES = {
  owner: { data: '*', permissions: '*' },

  // Figures only. No venue's operations, no guest, no staff record.
  finance: {
    data: ['financial', 'supplier-terms'],
    permissions: ['unit.open', 'figures.read'],
  },

  // The frontend's three names for the person who runs a venue: a
  // hotel, a cafe or restaurant, a club. One meaning here.
  'general-manager': manager,
  'unit-manager': manager,
  'venue-manager': manager,

  // Reception. Takes a payment through the till (with name and PIN, as
  // before), so it lists registers and opens the receipt it made; it
  // sees no takings, no settings and no staff record.
  'front-office': {
    data: ['operational', 'guest-personal'],
    permissions: [
      'unit.open',
      'users.names',
      'staff.self',
      'staff.names',
      'staff.identify',
      'till.registers',
      'till.receipt.open',
      'reception.read',
      'reception.write',
      'minibar.record',
      // The reception answers the phone when a guest has left something
      // behind (ADR 0024, "Lost and found").
      'found-items.report',
      'found-items.manage',
      // A guest's request is said once, at the desk, and reception sees
      // how far it is (ADR 0028).
      'tasks.read',
      'tasks.write',
      'tasks.mine',
      'faults.report',
      // The front office's own handover, and nobody else's.
      'handover.use',
    ],
  },

  // A room attendant: the rooms given to them, and nothing with a
  // guest's name on it. The board, assigning and inspecting are a
  // supervisor's, which is a manager (ADR 0026, decision 17). Of tasks,
  // their own and housekeeping's untaken ones, with the room and
  // without the stay (ADR 0028, decision 6). They find most faults, so
  // they may report one.
  housekeeping: {
    data: ['operational'],
    permissions: [
      'unit.open',
      'housekeeping.mine',
      'minibar.record',
      'tasks.mine',
      'faults.report',
      // They find most of what guests leave behind; they are told no stay.
      'found-items.report',
      'handover.use',
    ],
  },

  // A technician: their own tasks and the maintenance department's
  // untaken ones, which is where a fault goes. The second role the
  // frontend does not have (ADR 0026, amendment of 2026-12-18).
  maintenance: {
    data: ['operational'],
    permissions: ['unit.open', 'tasks.mine', 'faults.report', 'found-items.report', 'handover.use'],
  },

  // The account a till's tablet is signed in with: what the tablet app
  // calls, at the venue it stands in.
  'till-device': {
    data: ['operational', 'financial'],
    permissions: [
      'unit.open',
      'staff.names',
      'staff.identify',
      'catalog.read',
      'till.registers',
      'till.receipt.open',
      'till.operate',
      'tables.serve',
    ],
  },
} as const satisfies Record<string, RoleDefinition>;

export type RoleId = keyof typeof ROLES;

export class InvalidAccessRolesError extends Error {
  constructor(message: string) {
    super(`Invalid access roles: ${message}`);
    this.name = 'InvalidAccessRolesError';
  }
}

/**
 * The rules the two lists must keep, checked when this file loads:
 *
 *   - a role's id has the shape the database accepts;
 *   - a role holds a permission only if it may see the kind of data the
 *     permission exposes. This is what keeps a guest's name from a role
 *     that must not see one: there is no filter on answers, only the
 *     absence of every route that returns such data;
 *   - some role may manage access, or the last-owner rule guards nothing.
 *
 * Exported with its inputs as parameters so that a test can hand it
 * lists that break each rule.
 */
export function validateRoles(
  roles: Readonly<Record<string, RoleDefinitionOf<string>>>,
  permissions: Readonly<Record<string, PermissionDefinition>>,
): void {
  for (const [roleId, role] of Object.entries(roles)) {
    if (!isRoleId(roleId)) {
      throw new InvalidAccessRolesError(`"${roleId}" is not a role id the database accepts`);
    }
    if (role.permissions === '*') {
      if (role.data !== '*') {
        throw new InvalidAccessRolesError(
          `role "${roleId}" holds every permission but may not see every kind of data`,
        );
      }
      continue;
    }
    for (const name of role.permissions) {
      const permission = permissions[name];
      if (permission === undefined) {
        throw new InvalidAccessRolesError(`role "${roleId}" holds unknown permission "${name}"`);
      }
      if (permission.data !== null && role.data !== '*' && !role.data.includes(permission.data)) {
        throw new InvalidAccessRolesError(
          `role "${roleId}" holds "${name}", which exposes ${permission.data} data the role may not see`,
        );
      }
    }
  }
  const managesAccess = Object.values(roles).some(
    (role) => role.permissions === '*' || role.permissions.includes('access.manage'),
  );
  if (!managesAccess) {
    throw new InvalidAccessRolesError('no role may manage access');
  }
}
validateRoles(ROLES, PERMISSIONS);

function definitionOf(roleId: string): RoleDefinition | undefined {
  return Object.hasOwn(ROLES, roleId) ? ROLES[roleId as RoleId] : undefined;
}

/**
 * Does this role hold this permission? An id that names no role holds
 * nothing: a grant of a role that has since left this file opens
 * nothing, without an error.
 */
export function roleHolds(roleId: string, permission: Permission): boolean {
  const role = definitionOf(roleId);
  if (role === undefined) return false;
  return role.permissions === '*' || role.permissions.includes(permission);
}

/** What `org` is told about roles: which exist, and which may manage access. */
export const accessRoles: AccessRoles = {
  has: (roleId) => definitionOf(roleId) !== undefined,
  managesAccess: (roleId) => roleHolds(roleId, 'access.manage'),
};

/**
 * A role at a place, as the questions below need it. `id` is the grant's,
 * or `null` for what the development bypass holds, which is no grant.
 */
export type HeldRole = Pick<AccessGrant, 'roleId' | 'place'> & {
  readonly id: AccessGrantId | null;
};

/**
 * What a caller holds: their standing grants, read once per request by
 * the access check (`http/lib/access-guard.ts`). Every question about
 * what the caller may do is one of the four below.
 */
export type CallerAccess = {
  readonly grants: readonly HeldRole[];
};

const holdersOf = (access: CallerAccess, permission: Permission): HeldRole[] =>
  access.grants.filter((grant) => roleHolds(grant.roleId, permission));

/**
 * The departments a role works in (ADR 0028, decision 5). A staff
 * record has no department yet, so a user's departments follow from the
 * roles they hold: a task nobody has is offered to the people whose
 * role works in its department.
 *
 * A role that is absent works in none: a manager sees every task
 * through `tasks.read` and takes one by being given it.
 *
 * A first version. When staff records carry a department this map goes,
 * and the department is read from the staff member.
 */
const ROLE_DEPARTMENTS: Partial<Record<RoleId, readonly Department[]>> = {
  'front-office': ['front-office'],
  housekeeping: ['housekeeping'],
  maintenance: ['maintenance'],
};

/** The departments the caller works in at this venue: those of every role that reaches it. */
export function departmentsAtUnit(access: CallerAccess, unit: UnitPlace): Department[] {
  const found = new Set<Department>();
  for (const grant of access.grants) {
    if (!grantReachesUnit(grant.place, unit)) continue;
    const departments = Object.hasOwn(ROLE_DEPARTMENTS, grant.roleId)
      ? ROLE_DEPARTMENTS[grant.roleId as RoleId]
      : undefined;
    for (const department of departments ?? []) found.add(department);
  }
  return [...found];
}

/** At this venue: some grant holds the permission and reaches the venue. */
export function mayAtUnit(access: CallerAccess, permission: Permission, unit: UnitPlace): boolean {
  return holdersOf(access, permission).some((grant) => grantReachesUnit(grant.place, unit));
}

/**
 * How far the caller's handover notes go at this venue (ADR 0028,
 * "Handover notes"): every department for someone who holds
 * `handover.all` there, otherwise the departments they work in. A note
 * belongs to a department because the reception's name guests.
 *
 * The routes ask `handover.use` first; this says what that reaches.
 */
export function handoverReach(access: CallerAccess, unit: UnitPlace): 'all' | Department[] {
  return mayAtUnit(access, 'handover.all', unit) ? 'all' : departmentsAtUnit(access, unit);
}

/**
 * For this company as a whole: some grant holds the permission at the
 * group or at the company. A grant at one of its venues does not count.
 */
export function mayAtCompany(
  access: CallerAccess,
  permission: Permission,
  legalEntityId: LegalEntityId,
): boolean {
  return holdersOf(access, permission).some((grant) =>
    grantReachesCompany(grant.place, legalEntityId),
  );
}

/** At the group itself: some grant holds the permission and is held at the group. */
export function mayAtGroup(access: CallerAccess, permission: Permission): boolean {
  return holdersOf(access, permission).some((grant) => grantIsAtGroup(grant.place));
}

/** Somewhere: some grant holds the permission, wherever it is. */
export function mayAnywhere(access: CallerAccess, permission: Permission): boolean {
  return holdersOf(access, permission).length > 0;
}

/**
 * What the development bypass holds (ADR 0026, decision 9): everything,
 * everywhere. The bypass is no real account and has no grants; it is a
 * tool for a developer's machine and cannot be on in production
 * (ADR 0010).
 */
export function ownerOfEverything(): CallerAccess {
  const place: GrantPlace = { kind: 'group' };
  return { grants: [{ id: null, roleId: 'owner' satisfies RoleId, place }] };
}

export { ALL_PERMISSIONS };
