import type { AdminScreen, GroupScreen } from '@/core/access/types'
import type { IndustryId } from '@/core/packs'

/**
 * What of the frontend has arrived in this app.
 *
 * The frontend was built complete, on sample data, in its own repository. It
 * moves here piece by piece: a screen comes when the backend for it exists,
 * and nothing here runs on sample data. Until a screen has come, its place in
 * the navigation stays empty, so nobody is led to a screen that is not there.
 *
 * This file is the list. Moving a screen in means adding it here in the same
 * change, and nothing else has to know.
 */

/** Group-layer screens that are here. */
const GROUP_SCREENS: readonly GroupScreen[] = ['portfolio', 'compare', 'exceptions', 'company']

/** Administration screens that are here. */
const ADMIN_SCREENS: readonly AdminScreen[] = ['organization', 'users', 'modules']

/**
 * Screens of a unit's application that are here, by application and by module
 * slug ("menu", "inventory"). "home" is the unit's home screen.
 *
 * Per application, because the same slug is a different screen in each: a
 * cafe's Menu is not a restaurant's, and every application has its own home.
 * A shared module is listed for an application once it has been seen working
 * with that application's configuration.
 */
const UNIT_SCREENS: Readonly<Record<IndustryId, readonly string[]>> = {
  cafe: ['home', 'menu', 'analytics', 'team'],
  hotel: ['home', 'front-desk', 'reservations', 'rooms', 'housekeeping', 'revenue', 'team', 'tasks', 'maintenance'],
  restaurant: ['home', 'floor', 'menu', 'analytics', 'team'],
  nightclub: ['analytics', 'team'],
}

/**
 * Navigation items of a module that is here for another of its screens, but
 * which have not moved themselves: Team is here for Employees, and its
 * Schedule has no backend yet.
 */
const ITEMS_NOT_HERE: readonly string[] = ['schedule']

export const isUnitScreenHere = (industry: IndustryId, module: string): boolean => UNIT_SCREENS[industry].includes(module)
/** Is this navigation item here? False only for an item of a connected module whose own screen has not moved. */
export const isNavItemHere = (itemId: string): boolean => !ITEMS_NOT_HERE.includes(itemId)
export const isGroupScreenHere = (screen: GroupScreen): boolean => GROUP_SCREENS.includes(screen)
export const isAdminScreenHere = (screen: AdminScreen): boolean => ADMIN_SCREENS.includes(screen)
