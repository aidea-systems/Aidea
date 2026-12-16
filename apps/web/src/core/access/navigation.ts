import { isNavItemHere } from '@/core/connected'
import type { IndustryPack, NavGroup, NavItem } from '@/core/packs'

import { can, rolesAt } from './can'
import type { AccessScope, Persona } from './types'

export interface NavigationInput {
  pack: IndustryPack
  persona: Persona
  /** Scope of the unit whose application is open. */
  scope: AccessScope
  /** Filter 2: is the module switched on for this unit? */
  isEnabled: (module: string) => boolean
}

/**
 * The four filters of spec 5.3, in order. Filter 1 (industry) has already
 * happened: the item comes from the unit's pack. An item that fails is absent.
 */
export function canOpenNavItem({ persona, scope, isEnabled }: NavigationInput, item: NavItem): boolean {
  if (!isNavItemHere(item.id) || !isEnabled(item.module)) return false
  return can(persona, 'view', { type: 'module', module: item.module, category: item.category }, scope)
}

export function visibleNavigation(input: NavigationInput): NavGroup[] {
  return input.pack.navigation
    .map((group) => ({ ...group, items: group.items.filter((item) => canOpenNavItem(input, item)) }))
    .filter((group) => group.items.length > 0)
}

/** The navigation item a path under /unit/:unitId belongs to. The longest matching path wins. */
export function findNavItem(pack: IndustryPack, subpath: string): NavItem | undefined {
  const clean = subpath.replace(/^\/+|\/+$/g, '')
  let best: NavItem | undefined
  for (const group of pack.navigation) {
    for (const item of group.items) {
      const matches = item.path === '' ? clean === '' : clean === item.path || clean.startsWith(`${item.path}/`)
      if (matches && (!best || item.path.length > best.path.length)) best = item
    }
  }
  return best
}

/**
 * Where a persona lands inside a unit: the first landing preference of a role
 * they hold there, else the home screen, else the first item they may open.
 */
export function unitLandingItem(input: NavigationInput): NavItem | undefined {
  const visible = visibleNavigation(input).flatMap((group) => group.items)
  for (const role of rolesAt(input.persona, input.scope)) {
    for (const id of role.landing ?? []) {
      const item = visible.find((entry) => entry.id === id)
      if (item) return item
    }
  }
  return visible.find((item) => item.id === 'home') ?? visible[0]
}
