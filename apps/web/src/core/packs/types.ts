import type { LucideIcon } from 'lucide-react'
import type { RouteObject } from 'react-router'

import type { Action, DataCategory, RoleTemplate } from '@/core/access/types'
import type { AccentToken } from '@/design/tokens/accent'

import type { ModuleConfig } from './modules'

export const INDUSTRY_IDS = ['hotel', 'cafe', 'restaurant', 'nightclub'] as const
export type IndustryId = (typeof INDUSTRY_IDS)[number]

/** One skeleton, four contents (spec 5.2): every application has the same six groups. */
export const NAV_GROUPS = [
  { id: 'home', label: 'Home' },
  { id: 'operations', label: 'Operations' },
  { id: 'guests', label: 'Guests' },
  { id: 'products', label: 'Products and stock' },
  { id: 'team', label: 'Team' },
  { id: 'performance', label: 'Performance' },
] as const
export type NavGroupId = (typeof NAV_GROUPS)[number]['id']

export interface NavItem {
  /** Unique inside a pack. Role templates name these as landing preferences. */
  id: string
  label: string
  /** Relative to /unit/:unitId. '' is the unit's home screen. */
  path: string
  /** Module slug: decides entitlement (filter 2) and role (filter 3). */
  module: string
  /** Data category the screen shows: decides permission (filter 4). */
  category: DataCategory
  icon: LucideIcon
}

export interface NavGroup {
  id: NavGroupId
  label: string
  items: NavItem[]
}

/** Words that differ per industry. */
export type TermKey = 'location' | 'person' | 'item' | 'utilization'

export interface Term {
  one: string
  many: string
}

export type TermMap = Record<TermKey, Term>

/* The shapes below are provisional (spec 3.2: "Adjust during the build; keep the idea"). */

export interface HomeConfig {
  /** Widget ids for the home screen. Filled in when the home screens are built. */
  widgets: string[]
}

export interface MetricDefinition {
  id: string
  label: string
  definition: string
  source: string
}

/** A question the assistant offers inside a unit (spec 5.5). The wording and where "Open report" leads belong to the pack. */
export interface AssistantQuestion {
  /** Names the answer: the repository works it out from the unit's sample data and it is joined by this id. */
  id: string
  question: string
  /** Relative to the current context: where "Open report" leads. */
  reportPath: string
  /** The tab of that screen the figures are on. */
  reportTab?: string
  /** The kind of data the answer reveals. A persona who may not see it is not offered the question. */
  category?: DataCategory
  /** Set when only someone who may do this should be offered it: figures about every promoter are for the people who manage promoters. */
  requires?: { action: Action; module: string }
}

/** A question with its sample answer: what the assistant panel shows. */
export interface AssistantScript extends AssistantQuestion {
  answer: string
  /** Reporting period in words. */
  period: string
  sources: { label: string; value: string }[]
  completeness: string
}

/** Each industry application is a pack: one file that configures everything shared (spec 3.2). */
export interface IndustryPack {
  id: IndustryId
  /** "AIDEA Hotel" */
  label: string
  accent: AccentToken
  terms: TermMap
  /** The six groups (spec 5.2). */
  navigation: NavGroup[]
  home: HomeConfig
  metrics: MetricDefinition[]
  modules: ModuleConfig
  roles: RoleTemplate[]
  /** The suggested questions of the application, from its PRD. */
  assistant: AssistantQuestion[]
  /** Industry-only screens, mounted under /unit/:unitId. */
  routes: RouteObject[]
}

export type PackRegistry = Record<IndustryId, IndustryPack>

/** "Hotel" from "AIDEA Hotel": the industry as a plain word, for lists that mix applications. */
export const industryName = (pack: Pick<IndustryPack, 'label'>) => pack.label.replace(/^AIDEA /, '')
