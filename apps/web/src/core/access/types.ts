import type { OrgNodeKind } from '@/data/repositories'

/** Data categories (spec 6). Every navigation item and every restricted figure names one. */
export const DATA_CATEGORIES = [
  'financial',
  'hr',
  'guest-personal',
  'guest-sensitive',
  'security-incident',
  'supplier-terms',
  'operational',
] as const
export type DataCategory = (typeof DATA_CATEGORIES)[number]

export type Action = 'view' | 'create' | 'edit' | 'approve' | 'manage'

export type GroupScreen = 'portfolio' | 'compare' | 'exceptions' | 'company'
export type AdminScreen = 'organization' | 'users' | 'modules' | 'integrations'

/** The names of the group and administration screens, wherever they are written: navigation, titles, links. */
export const GROUP_SCREEN_LABELS: Record<GroupScreen, string> = {
  portfolio: 'Portfolio',
  compare: 'Compare',
  exceptions: 'Exceptions',
  company: 'Company',
}
export const ADMIN_SCREEN_LABELS: Record<AdminScreen, string> = {
  organization: 'Organization',
  users: 'Users and roles',
  modules: 'Modules',
  integrations: 'Integrations',
}

/** What is being accessed. */
export type Resource =
  /** Opening a unit at all. */
  | { type: 'unit' }
  /** A screen of a module, optionally narrowed to the data category it shows. */
  | { type: 'module'; module: string; category?: DataCategory }
  /** A kind of data, wherever it appears (a KPI, a column, a notification). */
  | { type: 'data'; category: DataCategory }
  | { type: 'group'; screen: GroupScreen }
  | { type: 'admin'; screen: AdminScreen }

/**
 * Where it is being accessed: an organization node and the path down to it
 * from the group. Built by core/context scopeOf().
 */
export interface AccessScope {
  nodeId: string
  /** From the group down to and including the node. */
  path: { id: string; kind: OrgNodeKind }[]
}

export interface RoleTemplate {
  id: string
  label: string
  /** Platform roles exist in every industry; industry roles belong to a pack. */
  kind: 'platform' | 'industry'
  /** One sentence on what the role is for. */
  summary: string
  modules: readonly string[] | '*'
  categories: readonly DataCategory[] | '*'
  actions: readonly Action[] | '*'
  /** Group-layer screens this role may open. */
  group?: readonly GroupScreen[]
  /** Administration screens this role may open. */
  admin?: readonly AdminScreen[]
  /** Navigation item ids to land on inside a unit, in order of preference. */
  landing?: readonly string[]
}

/** "Role at place" (spec 8.8). */
export interface Grant {
  roleId: string
  /** Organization node id. */
  at: string
  /** A grant at a unit reaches its outlets only when this is set. */
  withOutlets?: boolean
}

export type PersonaLanding = { kind: 'group' } | { kind: 'unit'; unitId: string; path: string }

export interface Persona {
  id: string
  /** The persona as the spec names it: "Hotel General Manager". */
  label: string
  /** An invented person. */
  name: string
  /** "General Manager at Hotel Navela and its outlets" */
  summary: string
  grants: Grant[]
  landing: PersonaLanding
  /** Personas whose flows are designed for a phone (spec 9). */
  device?: 'phone'
}
