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
const GROUP_SCREENS: readonly GroupScreen[] = []

/** Administration screens that are here. */
const ADMIN_SCREENS: readonly AdminScreen[] = ['organization', 'modules']

/**
 * Modules of a unit's application whose screens are here, by module slug
 * ("menu", "inventory"). "home" is the unit's home screen.
 */
const MODULE_SCREENS: readonly string[] = []

/**
 * Applications whose home screen is here. Every application has one at the
 * same place ("home", the unit's own address) and each is a different screen,
 * so the module list above cannot say it.
 */
const HOME_SCREENS: readonly IndustryId[] = ['cafe']

export const isHomeScreenHere = (industry: IndustryId): boolean => HOME_SCREENS.includes(industry)
export const isGroupScreenHere = (screen: GroupScreen): boolean => GROUP_SCREENS.includes(screen)
export const isAdminScreenHere = (screen: AdminScreen): boolean => ADMIN_SCREENS.includes(screen)
export const isModuleScreenHere = (module: string): boolean => MODULE_SCREENS.includes(module)
