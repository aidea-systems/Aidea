import type { RoleTemplate } from './types'

/**
 * Role templates, hard-coded for Phase 0. Platform roles stay here; industry
 * roles move into each pack's `roles` when the packs are filled in.
 *
 * `modules` are module slugs (spec 5.4). 'home' is the home screen of a unit.
 * `summary` is what Administration shows about the role (spec 8.8).
 */
const ALL_GROUP = ['portfolio', 'compare', 'exceptions', 'company'] as const
const ALL_ADMIN = ['organization', 'users', 'modules', 'integrations'] as const

const manager = (id: string, label: string, summary: string): RoleTemplate => ({
  id,
  label,
  kind: 'industry',
  summary,
  modules: '*',
  categories: '*',
  actions: '*',
})

export const ROLE_TEMPLATES: RoleTemplate[] = [
  {
    id: 'owner',
    label: 'Owner',
    kind: 'platform',
    summary: 'Everything below the place it is granted at, with the group layer and Administration.',
    modules: '*',
    categories: '*',
    actions: '*',
    group: ALL_GROUP,
    admin: ALL_ADMIN,
  },
  {
    // Must not see: operations screens, guest personal data, incidents. The exceptions
    // feed is operational throughout, so it is absent for this role and never an empty page.
    id: 'finance',
    label: 'Finance',
    kind: 'platform',
    summary: 'Financial figures and supplier terms, and approvals. No operations screens, guest data or incidents.',
    modules: ['finance', 'analytics', 'reports', 'revenue', 'ticketing', 'procurement'],
    categories: ['financial', 'supplier-terms'],
    actions: ['view', 'approve'],
    group: ['portfolio', 'compare', 'company'],
    landing: ['finance'],
  },
  {
    // One user, different role per unit: the Restaurant Manager is an Employee at Dim.
    id: 'employee',
    label: 'Employee',
    kind: 'platform',
    summary: 'Own tasks and the schedule. Nothing else of the unit.',
    modules: ['tasks', 'team'],
    categories: ['operational'],
    actions: ['view', 'edit'],
    landing: ['tasks'],
  },
  manager('general-manager', 'General Manager', 'Runs a hotel: every module and every kind of data of the property.'),
  manager('unit-manager', 'Manager', 'Runs a cafe or restaurant: every module and every kind of data of the unit.'),
  manager('venue-manager', 'Venue Manager', 'Runs a venue: every module and every kind of data, security incidents included.'),
  {
    // Must not see: finance, procurement, staff records.
    id: 'front-office',
    label: 'Front office',
    kind: 'industry',
    summary: 'Reception: front desk, reservations, rooms and guests. No finance, procurement or staff records.',
    modules: ['front-desk', 'reservations', 'rooms', 'guests', 'tasks'],
    categories: ['operational', 'guest-personal'],
    actions: ['view', 'create', 'edit'],
    landing: ['front-desk'],
  },
  {
    // Must not see: everything except assigned rooms and tasks.
    id: 'housekeeping',
    label: 'Housekeeping',
    kind: 'industry',
    summary: 'Assigned rooms and tasks, on a phone.',
    modules: ['housekeeping', 'tasks'],
    categories: ['operational'],
    actions: ['view', 'edit'],
    landing: ['housekeeping'],
  },
  {
    // Not a role of the original: a technician (apps/api, ADR 0026, amendment of 2026-12-18). Their own tasks
    // and the faults reported to maintenance, which are tasks; nothing else of the property.
    id: 'maintenance',
    label: 'Maintenance',
    kind: 'industry',
    summary: 'Own tasks and the faults reported to maintenance, on a phone.',
    modules: ['tasks'],
    categories: ['operational'],
    actions: ['view', 'edit'],
    landing: ['tasks'],
  },
  {
    // Not a role of the original: the account a till's tablet is signed in with (apps/api, ADR 0026).
    // It includes no screen of this app; it is listed so that Administration can name and describe it.
    // No action at all: with one, the access rules would let it open the unit it is granted at.
    id: 'till-device',
    label: 'Till device',
    kind: 'platform',
    summary: 'The account a till\'s tablet is signed in with. A register\'s work at one venue, in the till app. No screen here.',
    modules: [],
    categories: ['operational', 'financial'],
    actions: [],
  },
  {
    // Sees Kitchen, Recipes and Food safety. No guest contact data, no finance beyond food cost.
    id: 'kitchen',
    label: 'Kitchen',
    kind: 'industry',
    summary: 'Kitchen, recipes and food safety. No guest contact data, no finance beyond food cost.',
    modules: ['kitchen', 'recipes', 'food-safety'],
    categories: ['operational'],
    actions: ['view', 'create', 'edit'],
    landing: ['kitchen'],
  },
  {
    // Must not see: CRM, finance, stock, other events.
    id: 'door',
    label: 'Door',
    kind: 'industry',
    summary: 'Guest-list check-in at the door, on a phone.',
    modules: ['guest-lists'],
    categories: ['operational', 'guest-personal'],
    actions: ['view', 'edit'],
    landing: ['guest-lists'],
  },
  {
    // External. Assigned events and own lists only; record-level filtering arrives with the data.
    id: 'promoter',
    label: 'Promoter',
    kind: 'industry',
    summary: 'External. Own events and own guest lists only.',
    modules: ['promoters'],
    categories: ['operational'],
    actions: ['view', 'create'],
    landing: ['promoters'],
  },
]

const BY_ID = new Map(ROLE_TEMPLATES.map((role) => [role.id, role]))

export const roleById = (id: string): RoleTemplate | undefined => BY_ID.get(id)
