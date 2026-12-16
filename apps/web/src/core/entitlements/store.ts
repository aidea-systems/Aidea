import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { isUnitScreenHere } from '@/core/connected'
import type { IndustryId } from '@/core/packs'
import { getDisabledModules, hasServerSwitch, isAlwaysOn, setModuleEnabled } from '@/data/repositories'

/**
 * Enabled: switched on for the unit. Available: can be switched on. Planned:
 * listed only (spec 8.8). Here a module is also planned while the server has
 * no switch for it.
 */
export type ModuleState = 'enabled' | 'available' | 'planned'

/** The home screen of a unit is not a module and cannot be switched off. */
export const HOME_MODULE = 'home'

const NONE: Record<string, string[]> = {}
const ENTITLEMENTS_KEY = ['entitlements']

/**
 * Which modules are switched off for which unit (spec 5.3, filter 2), read
 * from the server. Administration > Modules changes it.
 */
export function useDisabledModules(): Record<string, string[]> {
  return useEntitlementsQuery().data ?? NONE
}

/** The same read with its loading and error state, for the screen that edits it. */
export function useEntitlementsQuery() {
  return useQuery({ queryKey: ENTITLEMENTS_KEY, queryFn: getDisabledModules, staleTime: Infinity })
}

/** Switches a module on or off for one unit. The navigation follows at once. */
export function useSetModuleEnabled() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ unitId, module, enabled, industry }: { unitId: string; module: string; enabled: boolean; industry: IndustryId }) =>
      module === HOME_MODULE ? getDisabledModules() : setModuleEnabled(unitId, module, enabled, industry),
    onSuccess: (disabled) => queryClient.setQueryData(ENTITLEMENTS_KEY, disabled),
  })
}

/** What Administration > Modules says about a module of a unit's application. */
export function moduleState(disabled: Record<string, string[]>, unitId: string, module: string, industry: IndustryId): ModuleState {
  // A name can be a different module in another application: a hotel's reservations are not a restaurant's.
  if (isAlwaysOn(module)) return 'enabled'
  if (!hasServerSwitch(module, industry)) return 'planned'
  return (disabled[unitId] ?? []).includes(module) ? 'available' : 'enabled'
}

/**
 * Is the module in the unit's navigation? Its screen has to be in this app
 * for the unit's application (core/connected), and its switch has to be on.
 *
 * The home screen has no switch of its own. It is absent while the backend
 * module its figures come from is off for the unit: the server's answer then
 * lists "home" among what is off (data/repositories/entitlements).
 */
export function isModuleEnabled(disabled: Record<string, string[]>, unitId: string, module: string, industry: IndustryId): boolean {
  if (!isUnitScreenHere(industry, module)) return false
  if (module === HOME_MODULE) return !(disabled[unitId] ?? []).includes(HOME_MODULE)
  return moduleState(disabled, unitId, module, industry) === 'enabled'
}
