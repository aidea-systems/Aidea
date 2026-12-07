import { apiGet, apiPost } from '../api/http'
import type { ModuleStatesResponse, OrganizationResponse } from '../api/types'

/**
 * Module switches, read from and written to the API.
 *
 * The screens name modules by what a person opens ("menu", "inventory",
 * "team"). The backend switches capabilities ("catalog", later "till"). This
 * table says which backend module a screen module follows. A module that is
 * not in it has no backend yet: it cannot be switched, and Administration
 * shows it as planned.
 *
 * Add a line here in the same change that connects a module's first screen.
 */
const SERVER_MODULE: Readonly<Record<string, string>> = {
  menu: 'catalog',
}

/** Does this module have a switch on the server? */
export const hasServerSwitch = (module: string): boolean => Object.hasOwn(SERVER_MODULE, module)

/**
 * From each unit's module states to the shape the screens read: per unit, the
 * modules that have a switch and are switched off.
 */
export function disabledModulesOf(states: ReadonlyMap<string, ModuleStatesResponse>): Record<string, string[]> {
  const disabled: Record<string, string[]> = {}
  for (const [unitId, state] of states) {
    const on = new Set(state.modules.filter((entry) => entry.enabled).map((entry) => entry.key))
    disabled[unitId] = Object.entries(SERVER_MODULE)
      .filter(([, serverModule]) => !on.has(serverModule))
      .map(([module]) => module)
  }
  return disabled
}

/** Modules switched off, per unit. One request for the units, then one per unit: a tenant has a handful. */
export async function getDisabledModules(): Promise<Record<string, string[]>> {
  const organization = await apiGet<OrganizationResponse>('/v1/organization')
  const states = await Promise.all(
    organization.businessUnits.map(
      async (unit) => [unit.id, await apiGet<ModuleStatesResponse>(`/v1/business-units/${encodeURIComponent(unit.id)}/modules`)] as const,
    ),
  )
  return disabledModulesOf(new Map(states))
}

/**
 * Administration, Modules: switches a module on or off for one unit. The
 * server refuses when the unit is closed or another module depends on this
 * one; the screen then says that nothing was changed.
 */
export async function setModuleEnabled(unitId: string, module: string, enabled: boolean): Promise<Record<string, string[]>> {
  const serverModule = SERVER_MODULE[module]
  if (!hasServerSwitch(module) || serverModule === undefined) {
    throw new Error(`The module "${module}" has no switch on the server.`)
  }
  await apiPost<ModuleStatesResponse>(
    `/v1/business-units/${encodeURIComponent(unitId)}/modules/${encodeURIComponent(serverModule)}/${enabled ? 'enable' : 'disable'}`,
  )
  // Read everything again: the answer above covers one unit, and the screens hold all of them.
  return getDisabledModules()
}
