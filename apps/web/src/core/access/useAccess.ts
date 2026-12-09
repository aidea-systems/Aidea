import { useMemo } from 'react'

import { scopeOf, isUnitNode, type OrgIndex } from '@/core/context/organization'
import { isAdminScreenHere, isGroupScreenHere } from '@/core/connected'
import { useOrg } from '@/core/context/OrgProvider'
import { isModuleEnabled, useDisabledModules } from '@/core/entitlements'
import { usePacks, type NavGroup, type NavItem, type PackRegistry } from '@/core/packs'
import type { LinkTarget, OrgNodeView } from '@/data/repositories'

import { can } from './can'
import { canOpenNavItem, findNavItem, unitLandingItem, visibleNavigation, type NavigationInput } from './navigation'
import { usePersona } from './session'
import type { Action, AdminScreen, DataCategory, GroupScreen, Persona, Resource } from './types'

export const unitHref = (unitId: string, path = '') => (path ? `/unit/${unitId}/${path}` : `/unit/${unitId}`)

const ADMIN_SCREENS: readonly AdminScreen[] = ['organization', 'users', 'modules', 'integrations']

export interface Access {
  persona: Persona
  /** can() bound to the current persona. Pass a node id to scope the question. */
  can: (action: Action, resource: Resource, nodeId?: string) => boolean
  canOpenUnit: (unitId: string) => boolean
  /** The four filters of spec 5.3 for a path under /unit/:unitId. */
  canOpenUnitPath: (unitId: string, path: string) => boolean
  canOpenGroup: (screen: GroupScreen, companyId?: string) => boolean
  canOpenAdmin: (screen: AdminScreen) => boolean
  /** May this persona see data of this category at this unit? */
  canSee: (category: DataCategory, unitId: string) => boolean
  /** A notification or search result, turned into a route. null when the persona may not follow it. */
  hrefFor: (target: LinkTarget, unitId: string) => string | null
  /** The six groups of a unit, filtered. */
  navigation: (unitId: string) => NavGroup[]
  navItemAt: (unitId: string, path: string) => NavItem | undefined
  /**
   * Absolute path of the screen this persona lands on inside a unit: the unit's own address while none of
   * its screens is in this app yet (core/connected). null when they may not open the unit.
   */
  unitLanding: (unitId: string) => string | null
  /** Outlets of a unit that this persona may open. */
  outletsOf: (unitId: string) => OrgNodeView[]
  /** Where this persona starts: their own landing, else the first thing they may open. */
  home: () => string
}

export function createAccess(
  persona: Persona,
  org: OrgIndex,
  packs: PackRegistry,
  disabled: Record<string, string[]>,
): Access {
  const input = (unitId: string): NavigationInput | null => {
    const node = org.byId.get(unitId)
    const scope = scopeOf(org, unitId)
    if (!isUnitNode(node) || !scope) return null
    return { pack: packs[node.industry], persona, scope, isEnabled: (module) => isModuleEnabled(disabled, unitId, module, node.industry) }
  }

  const access: Access = {
    persona,
    can: (action, resource, nodeId) => {
      if (nodeId === undefined) return can(persona, action, resource)
      const scope = scopeOf(org, nodeId)
      return scope ? can(persona, action, resource, scope) : false
    },
    canOpenUnit: (unitId) => access.unitLanding(unitId) !== null,
    canOpenUnitPath: (unitId, path) => {
      const context = input(unitId)
      if (!context) return false
      const item = findNavItem(context.pack, path)
      return item ? canOpenNavItem(context, item) : false
    },
    // A screen that has not moved into this app yet cannot be opened by anyone (core/connected).
    canOpenGroup: (screen, companyId) => isGroupScreenHere(screen) && access.can('view', { type: 'group', screen }, companyId),
    canOpenAdmin: (screen) => isAdminScreenHere(screen) && access.can('view', { type: 'admin', screen }),
    canSee: (category, unitId) => access.can('view', { type: 'data', category }, unitId),
    hrefFor: (target, unitId) => {
      if (target.kind === 'admin') return access.canOpenAdmin(target.screen) ? `/admin/${target.screen}` : null
      return access.canOpenUnitPath(unitId, target.path) ? unitHref(unitId, target.path) : null
    },
    navigation: (unitId) => {
      const context = input(unitId)
      return context ? visibleNavigation(context) : []
    },
    navItemAt: (unitId, path) => {
      const context = input(unitId)
      return context ? findNavItem(context.pack, path) : undefined
    },
    unitLanding: (unitId) => {
      const context = input(unitId)
      if (!context) return null
      const item = unitLandingItem(context)
      if (item) return unitHref(unitId, item.path)
      // No screen of this unit is here, or none is switched on. Someone who holds a role at the unit
      // may still open it; the unit's page then says that nothing is connected yet.
      return can(persona, 'view', { type: 'unit' }, context.scope) ? unitHref(unitId) : null
    },
    outletsOf: (unitId) =>
      (org.childrenOf.get(unitId) ?? []).filter((node) => node.kind === 'outlet' && access.canOpenUnit(node.id)),
    home: () => {
      const landing = persona.landing
      if (landing.kind === 'unit' && access.canOpenUnitPath(landing.unitId, landing.path)) {
        return unitHref(landing.unitId, landing.path)
      }
      if (access.canOpenGroup('portfolio')) return '/group'
      // A unit with a screen to show comes first, then Administration, then a unit that can only say
      // that nothing is connected yet.
      const units = org.nodes.filter(isUnitNode)
      const withScreens = units.find((node) => access.navigation(node.id).length > 0)
      const first = withScreens ? access.unitLanding(withScreens.id) : null
      if (first) return first
      if (ADMIN_SCREENS.some((screen) => access.canOpenAdmin(screen))) return '/admin'
      for (const node of units) {
        const href = access.unitLanding(node.id)
        if (href) return href
      }
      return '/no-access'
    },
  }
  return access
}

/** Access questions for the current persona. Use inside the application shell. */
export function useAccess(): Access {
  const persona = usePersona()
  const org = useOrg()
  const packs = usePacks()
  const disabled = useDisabledModules()
  return useMemo(() => createAccess(persona, org, packs, disabled), [persona, org, packs, disabled])
}
