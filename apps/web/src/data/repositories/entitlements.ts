import { apiGet, apiPost } from '../api/http'
import type { ModuleStatesResponse, OrganizationResponse } from '../api/types'

/**
 * Module switches, read from and written to the API.
 *
 * The screens name modules by what a person opens ("menu", "inventory",
 * "team"). The backend switches capabilities ("catalog", "accommodation").
 * These tables say which backend module a screen module follows. A module
 * that is in neither has no backend yet: it cannot be switched, and
 * Administration shows it as planned.
 *
 * Two tables, because a name can mean different things in different
 * applications. A hotel's "reservations" are rooms held for guests; a
 * restaurant's are tables held for diners, and have no backend yet. What
 * means the same everywhere is in the first; what belongs to one application
 * is in the second, under that application, and applies to no other.
 *
 * Add a line here in the same change that connects a module's first screen.
 */
const SERVER_MODULE: Readonly<Record<string, string>> = {
  menu: 'catalog',
}
const SERVER_MODULE_OF: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // A hotel's front desk, its reservations, its rooms and their cleaning are one capability on the server.
  // Tasks mean the same in every application, and are listed here because only the hotel's screen has moved:
  // elsewhere a switch would open nothing. Maintenance follows the same switch: a fault is a task.
  hotel: { 'front-desk': 'accommodation', reservations: 'accommodation', rooms: 'accommodation', housekeeping: 'accommodation', revenue: 'accommodation', tasks: 'tasks', maintenance: 'tasks' },
  // Analytics reads the till's receipts. A hotel's Analytics is of room nights and has not moved.
  cafe: { analytics: 'till' },
  // A restaurant's floor is its tables and their open bills.
  restaurant: { analytics: 'till', floor: 'table-service' },
  nightclub: { analytics: 'till' },
}

/**
 * Screen modules that follow a backend module which is always on and has no
 * switch: Team is the staff records of `org`. They are enabled for every
 * unit, and Administration shows them as on without a switch.
 */
const ALWAYS_ON: ReadonlySet<string> = new Set(['team'])

/** Does this screen module follow a backend module that is always on? */
export const isAlwaysOn = (module: string): boolean => ALWAYS_ON.has(module)

/** The backend module a screen module follows in an application, if it has one. */
function serverModuleOf(module: string, industry: string | undefined): string | undefined {
  const own = industry === undefined ? undefined : SERVER_MODULE_OF[industry]
  if (own !== undefined && Object.hasOwn(own, module)) return own[module]
  return Object.hasOwn(SERVER_MODULE, module) ? SERVER_MODULE[module] : undefined
}

/** Every screen module of an application that has a switch on the server, with the backend module it follows. */
const switchable = (industry: string | undefined): [string, string][] =>
  Object.entries({ ...SERVER_MODULE, ...(industry === undefined ? {} : SERVER_MODULE_OF[industry]) })

/**
 * The home screen of a unit is not a module and has no switch of its own.
 * But a home screen shows the figures of one backend module, and without it
 * has nothing to show: a cafe's Today is its till's sales. So a unit's home
 * counts as switched off while that module is off for the unit. An
 * application that is not listed has a home screen that needs nothing.
 */
const HOME_MODULE = 'home'
const HOME_NEEDS: Readonly<Record<string, string>> = {
  cafe: 'till',
  restaurant: 'till',
  hotel: 'accommodation',
}

/** Does this module have a switch on the server, for a unit of this application? */
export const hasServerSwitch = (module: string, industry?: string): boolean => serverModuleOf(module, industry) !== undefined

/**
 * From each unit's module states to the shape the screens read: per unit, the
 * modules that have a switch and are switched off, and "home" when the
 * unit's home screen has nothing to show (`industryOf` says which
 * application a unit runs).
 */
export function disabledModulesOf(
  states: ReadonlyMap<string, ModuleStatesResponse>,
  industryOf: ReadonlyMap<string, string> = new Map(),
): Record<string, string[]> {
  const disabled: Record<string, string[]> = {}
  for (const [unitId, state] of states) {
    const on = new Set(state.modules.filter((entry) => entry.enabled).map((entry) => entry.key))
    const industry = industryOf.get(unitId)
    const off = switchable(industry)
      .filter(([, serverModule]) => !on.has(serverModule))
      .map(([module]) => module)
    const homeNeeds = HOME_NEEDS[industry ?? '']
    if (homeNeeds !== undefined && !on.has(homeNeeds)) off.push(HOME_MODULE)
    disabled[unitId] = off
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
  return disabledModulesOf(new Map(states), new Map(organization.businessUnits.map((unit) => [unit.id, unit.industry])))
}

/**
 * Administration, Modules: switches a module on or off for one unit. The
 * server refuses when the unit is closed or another module depends on this
 * one; the screen then says that nothing was changed.
 */
export async function setModuleEnabled(unitId: string, module: string, enabled: boolean, industry?: string): Promise<Record<string, string[]>> {
  const serverModule = serverModuleOf(module, industry)
  if (serverModule === undefined) {
    throw new Error(`The module "${module}" has no switch on the server.`)
  }
  await apiPost<ModuleStatesResponse>(
    `/v1/business-units/${encodeURIComponent(unitId)}/modules/${encodeURIComponent(serverModule)}/${enabled ? 'enable' : 'disable'}`,
  )
  // Read everything again: the answer above covers one unit, and the screens hold all of them.
  return getDisabledModules()
}
