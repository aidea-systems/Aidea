import { describe, expect, it } from 'vitest'

import { createAccess } from '@/core/access'
import { indexOrganization } from '@/core/context/organization'
import { isModuleEnabled, modulesOfPack, moduleState } from '@/core/entitlements'
import type { OrganizationView, PersonaView } from '@/data/repositories'

import { PACKS } from './packs'

/**
 * What a signed-in user finds while most of the frontend has not moved into
 * this app yet: only what is listed in core/connected can be opened, and
 * nothing leads to a screen that is not there.
 *
 * These assertions name what is connected today. When a screen moves in, the
 * line that says it is absent is the one to change.
 */

const ORGANIZATION: OrganizationView = {
  nodes: [
    { id: 'group', kind: 'group', name: 'Grupa Dunav', parentId: null },
    { id: 'company', kind: 'company', name: 'Hoteli d.o.o.', parentId: 'group' },
    { id: 'hotel', kind: 'unit', name: 'Hotel Dunav', parentId: 'company', industry: 'hotel' },
    { id: 'lobby', kind: 'outlet', name: 'Lobby bar', parentId: 'hotel', industry: 'cafe' },
    { id: 'restoran', kind: 'outlet', name: 'Restoran Dunav', parentId: 'hotel', industry: 'restaurant' },
    { id: 'cafe', kind: 'unit', name: 'Caffe bar Centar', parentId: 'company', industry: 'cafe' },
  ],
}
const OWNER: PersonaView = {
  id: 'user-1',
  label: 'Owner',
  name: 'ana@example.com',
  summary: 'Owner at Grupa Dunav',
  grants: [{ roleId: 'owner', at: 'group' }],
  landing: { kind: 'group' },
}
const STRANGER: PersonaView = { ...OWNER, id: 'user-2', grants: [] }

const org = indexOrganization(ORGANIZATION)
const NOTHING_OFF: Record<string, string[]> = {}
const access = createAccess(OWNER, org, PACKS, NOTHING_OFF)

describe('the owner in an app where little is connected', () => {
  it('opens the three Administration screens that are here and no others', () => {
    expect(access.canOpenAdmin('organization')).toBe(true)
    expect(access.canOpenAdmin('modules')).toBe(true)
    expect(access.canOpenAdmin('users')).toBe(true)
    expect(access.canOpenAdmin('integrations')).toBe(false)
  })

  it('finds every group screen: Portfolio, Compare, Exceptions and the company page', () => {
    expect(access.canOpenGroup('portfolio')).toBe(true)
    expect(access.canOpenGroup('compare')).toBe(true)
    expect(access.canOpenGroup('exceptions')).toBe(true)
    expect(access.canOpenGroup('company', 'company')).toBe(true)
  })

  it('lands on Portfolio', () => {
    expect(access.home()).toBe('/group')
  })

  it('finds Today, Menu, Employees and Analytics, and nothing else, at a cafe and at an outlet that is one', () => {
    for (const id of ['lobby', 'cafe']) {
      expect(access.unitLanding(id)).toBe(`/unit/${id}`)
      expect(access.navigation(id).flatMap((group) => group.items.map((item) => item.label))).toEqual(['Today', 'Menu', 'Employees', 'Analytics'])
      expect(access.canOpenUnitPath(id, '')).toBe(true)
      expect(access.canOpenUnitPath(id, 'analytics')).toBe(true)
      expect(access.canOpenUnitPath(id, 'menu')).toBe(true)
      expect(access.canOpenUnitPath(id, 'team')).toBe(true)
      // Team is here for Employees; its Schedule has not moved.
      expect(access.canOpenUnitPath(id, 'team/schedule')).toBe(false)
      expect(access.canOpenUnitPath(id, 'inventory')).toBe(false)
    }
  })

  it('finds Today\'s service, Floor and tables, Menu, Employees and Analytics at a restaurant, and none of its other screens', () => {
    expect(access.unitLanding('restoran')).toBe('/unit/restoran')
    expect(access.navigation('restoran').flatMap((group) => group.items.map((item) => item.label))).toEqual(["Today's service", 'Floor and tables', 'Menu', 'Employees', 'Analytics'])
    for (const path of ['', 'floor', 'menu', 'analytics', 'team']) expect(access.canOpenUnitPath('restoran', path)).toBe(true)
    // Reservations, Kitchen and Food safety have no backend yet.
    for (const path of ['reservations', 'kitchen', 'food-safety']) expect(access.canOpenUnitPath('restoran', path)).toBe(false)
    // The floor is table service's: off with its switch, and not finance's to see.
    expect(createAccess(OWNER, org, PACKS, { restoran: ['floor'] }).canOpenUnitPath('restoran', 'floor')).toBe(false)
    const finance = createAccess({ ...OWNER, id: 'user-4', grants: [{ roleId: 'finance', at: 'company' }] }, org, PACKS, NOTHING_OFF)
    expect(finance.canOpenUnitPath('restoran', 'floor')).toBe(false)
    // Its Today is the till's, and table service cannot be on without the till: with the till off
    // the floor is off as well, and the restaurant opens on Menu.
    const tillOff = createAccess(OWNER, org, PACKS, { restoran: ['home', 'analytics', 'floor'] })
    expect(tillOff.canOpenUnitPath('restoran', '')).toBe(false)
    expect(tillOff.unitLanding('restoran')).toBe('/unit/restoran/menu')
  })

  it('has no Menu at a cafe whose catalog is switched off', () => {
    const catalogOff = createAccess(OWNER, org, PACKS, { cafe: ['menu'] })
    expect(catalogOff.canOpenUnitPath('cafe', 'menu')).toBe(false)
    expect(catalogOff.canOpenUnitPath('cafe', '')).toBe(true)
  })

  it('finds Today, Front desk, Reservations, Rooms, Housekeeping, Maintenance, Tasks and Revenue at a hotel, which opens on its Today', () => {
    expect(access.navigation('hotel').flatMap((group) => group.items.map((item) => item.label))).toEqual(['Today', 'Front desk', 'Reservations', 'Rooms', 'Housekeeping', 'Maintenance', 'Tasks', 'Employees', 'Revenue'])
    expect(access.unitLanding('hotel')).toBe('/unit/hotel')
    expect(access.canOpenUnitPath('hotel', 'front-desk')).toBe(true)
    expect(access.canOpenUnitPath('hotel', 'reservations')).toBe(true)
    expect(access.canOpenUnitPath('hotel', 'rooms')).toBe(true)
    // The guest's bill is a page under Reservations and goes where it goes.
    expect(access.canOpenUnitPath('hotel', 'reservations/res-1/bill')).toBe(true)
    expect(access.canOpenUnitPath('hotel', 'housekeeping')).toBe(true)
    expect(access.canOpenUnitPath('hotel', 'tasks')).toBe(true)
    // Maintenance stands beside Tasks: a fault is a task for the maintenance department.
    expect(access.canOpenUnitPath('hotel', 'maintenance')).toBe(true)
    // Its Today is its home; the screens housekeeping's leftovers belong to have not moved.
    expect(access.canOpenUnitPath('hotel', '')).toBe(true)
    expect(access.canOpenUnitPath('hotel', 'room-standards')).toBe(false)
    expect(access.outletsOf('hotel').map((node) => node.id)).toEqual(['lobby', 'restoran'])
    expect(access.unitLanding('nowhere')).toBeNull()
  })

  it('keeps Maintenance, Tasks and Employees at a hotel whose accommodation is switched off, and only Employees when tasks are off too', () => {
    // As the server's answer says it: Today needs accommodation too (data/repositories/entitlements).
    const accommodationOff = ['front-desk', 'reservations', 'rooms', 'housekeeping', 'revenue', 'home']
    const off = createAccess(OWNER, org, PACKS, { hotel: accommodationOff })
    // Tasks are a switch of their own: work for the departments needs no rooms. Maintenance is first in the pack's menu.
    expect(off.unitLanding('hotel')).toBe('/unit/hotel/maintenance')
    expect(off.navigation('hotel').flatMap((group) => group.items.map((item) => item.label))).toEqual(['Maintenance', 'Tasks', 'Employees'])

    // Maintenance follows the same switch as Tasks, and the server's answer lists both.
    const bothOff = createAccess(OWNER, org, PACKS, { hotel: [...accommodationOff, 'tasks', 'maintenance'] })
    // Staff belong to the organization, which is always on.
    expect(bothOff.unitLanding('hotel')).toBe('/unit/hotel/team')
    expect(bothOff.navigation('hotel').flatMap((group) => group.items.map((item) => item.label))).toEqual(['Employees'])
    expect(bothOff.canOpenUnitPath('hotel', 'tasks')).toBe(false)
    expect(bothOff.canOpenUnitPath('hotel', 'maintenance')).toBe(false)
    expect(off.canOpenUnitPath('hotel', 'reservations')).toBe(false)
    expect(off.canOpenUnitPath('hotel', 'front-desk')).toBe(false)
    expect(off.canOpenUnitPath('hotel', 'reservations/res-1/bill')).toBe(false)
    expect(off.canOpenUnitPath('hotel', 'housekeeping')).toBe(false)
  })

  it('does not give a restaurant the hotel\'s reservations', () => {
    // The same name is another screen there, with no backend yet.
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'reservations', 'restaurant')).toBe(false)
    expect(moduleState(NOTHING_OFF, 'unit', 'reservations', 'restaurant')).toBe('planned')
    expect(moduleState(NOTHING_OFF, 'unit', 'reservations', 'hotel')).toBe('enabled')
    expect(moduleState({ unit: ['reservations', 'rooms'] }, 'unit', 'rooms', 'hotel')).toBe('available')
  })

  it('has no Today at a cafe whose till is switched off', () => {
    // Analytics reads the till's receipts too, so it goes with Today.
    const tillOff = createAccess(OWNER, org, PACKS, { cafe: ['home', 'analytics'] })
    expect(tillOff.canOpenUnitPath('cafe', '')).toBe(false)
    // The price list is the catalog's, so Menu is still there, and is where the venue opens.
    expect(tillOff.navigation('cafe').flatMap((group) => group.items.map((item) => item.label))).toEqual(['Menu', 'Employees'])
    expect(tillOff.unitLanding('cafe')).toBe('/unit/cafe/menu')
    // Another cafe is not affected.
    expect(tillOff.canOpenUnitPath('lobby', '')).toBe(true)
  })
})

describe('people who hold narrower roles, as the server hands them out', () => {
  const holding = (...grants: PersonaView['grants']) => createAccess({ ...OWNER, id: 'user-3', grants }, org, PACKS, NOTHING_OFF)
  const labels = (who: ReturnType<typeof holding>, unitId: string) => who.navigation(unitId).flatMap((group) => group.items.map((item) => item.label))
  const opensNothingAbove = (who: ReturnType<typeof holding>) => !who.canOpenGroup('portfolio') && !who.canOpenAdmin('organization') && !who.canOpenAdmin('users') && !who.canOpenAdmin('modules')

  it('gives the front office the reception\'s three screens and Tasks at its hotel, and lands it on the front desk', () => {
    const reception = holding({ roleId: 'front-office', at: 'hotel' })

    expect(labels(reception, 'hotel')).toEqual(['Front desk', 'Reservations', 'Rooms', 'Tasks'])
    expect(reception.canOpenUnitPath('hotel', 'housekeeping')).toBe(false)
    expect(reception.home()).toBe('/unit/hotel/front-desk')
    expect(reception.canOpenUnit('cafe')).toBe(false)
    expect(reception.canOpenUnit('lobby')).toBe(false)
    expect(opensNothingAbove(reception)).toBe(true)
  })

  it('gives housekeeping its rooms and its tasks, and nothing else', () => {
    const housekeeper = holding({ roleId: 'housekeeping', at: 'hotel' })

    expect(labels(housekeeper, 'hotel')).toEqual(['Housekeeping', 'Tasks'])
    expect(housekeeper.canOpenUnitPath('hotel', 'front-desk')).toBe(false)
    expect(housekeeper.home()).toBe('/unit/hotel/housekeeping')
    expect(opensNothingAbove(housekeeper)).toBe(true)
  })

  it('gives a technician their tasks, where the faults reported to maintenance arrive, and nothing else', () => {
    const technician = holding({ roleId: 'maintenance', at: 'hotel' })

    expect(labels(technician, 'hotel')).toEqual(['Tasks'])
    // The Maintenance screen is for whoever runs the venue: it lists every fault.
    expect(technician.canOpenUnitPath('hotel', 'maintenance')).toBe(false)
    expect(technician.canOpenUnitPath('hotel', 'rooms')).toBe(false)
    expect(technician.canOpenUnitPath('hotel', 'front-desk')).toBe(false)
    expect(technician.home()).toBe('/unit/hotel/tasks')
    expect(opensNothingAbove(technician)).toBe(true)
  })

  it('gives a manager every screen of the venue, and of its outlets when the grant reaches them', () => {
    const manager = holding({ roleId: 'general-manager', at: 'hotel', withOutlets: true })
    const withoutOutlets = holding({ roleId: 'general-manager', at: 'hotel' })

    expect(labels(manager, 'hotel')).toEqual(['Today', 'Front desk', 'Reservations', 'Rooms', 'Housekeeping', 'Maintenance', 'Tasks', 'Employees', 'Revenue'])
    expect(labels(manager, 'lobby')).toEqual(['Today', 'Menu', 'Employees', 'Analytics'])
    expect(manager.canOpenUnit('cafe')).toBe(false)
    expect(withoutOutlets.canOpenUnit('lobby')).toBe(false)
    // The hotel's Today is where whoever runs it starts.
    expect(manager.home()).toBe('/unit/hotel')
    expect(opensNothingAbove(manager)).toBe(true)
  })

  it('gives finance at a company the Portfolio, a hotel\'s Revenue and a venue\'s Analytics, and no other screen of a venue', () => {
    const finance = holding({ roleId: 'finance', at: 'company' })

    expect(finance.canOpenGroup('portfolio')).toBe(true)
    expect(finance.home()).toBe('/group')
    expect(labels(finance, 'hotel')).toEqual(['Revenue'])
    expect(labels(finance, 'cafe')).toEqual(['Analytics'])
    expect(finance.canOpenAdmin('organization')).toBe(false)
  })

  it('opens nothing for the account of a till\'s tablet, a role these screens do not have', () => {
    const tablet = holding({ roleId: 'till-device', at: 'cafe' })

    expect(tablet.canOpenUnit('cafe')).toBe(false)
    expect(tablet.home()).toBe('/no-access')
  })
})

describe('someone who holds no role', () => {
  const none = createAccess(STRANGER, org, PACKS, NOTHING_OFF)

  it('opens nothing and has nowhere to land', () => {
    expect(none.canOpenAdmin('organization')).toBe(false)
    expect(none.unitLanding('cafe')).toBeNull()
    expect(none.home()).toBe('/no-access')
  })
})

describe('module states on Administration > Modules', () => {
  it('shows a module with a server switch as enabled or available, Team as always on, and every other as planned', () => {
    const modules = modulesOfPack(PACKS.cafe).map((entry) => entry.module)
    expect(modules).toContain('menu')

    expect(moduleState(NOTHING_OFF, 'cafe', 'menu', 'cafe')).toBe('enabled')
    expect(moduleState({ cafe: ['menu'] }, 'cafe', 'menu', 'cafe')).toBe('available')
    // Switched off for one unit says nothing about another.
    expect(moduleState({ cafe: ['menu'] }, 'lobby', 'menu', 'cafe')).toBe('enabled')

    // Team follows the organization's staff, which has no switch.
    expect(moduleState({ cafe: ['team'] }, 'cafe', 'team', 'cafe')).toBe('enabled')

    // Analytics follows the till.
    expect(moduleState(NOTHING_OFF, 'cafe', 'analytics', 'cafe')).toBe('enabled')
    expect(moduleState({ cafe: ['analytics'] }, 'cafe', 'analytics', 'cafe')).toBe('available')

    for (const module of modules.filter((entry) => entry !== 'menu' && entry !== 'team' && entry !== 'analytics')) {
      expect(moduleState(NOTHING_OFF, 'cafe', module, 'cafe')).toBe('planned')
    }
  })

  it('keeps a screen out of the navigation until it is here for that application, even when its switch is on', () => {
    expect(moduleState(NOTHING_OFF, 'unit', 'menu', 'cafe')).toBe('enabled')
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'menu', 'cafe')).toBe(true)
    // A restaurant's Menu is a screen of its own, and is here; a night club's Bar menu has not moved.
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'menu', 'restaurant')).toBe(true)
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'menu', 'nightclub')).toBe(false)
  })

  it('has a home screen for the applications whose home is here, while the module behind it is on', () => {
    expect(isModuleEnabled(NOTHING_OFF, 'cafe', 'home', 'cafe')).toBe(true)
    expect(isModuleEnabled({ cafe: ['home'] }, 'cafe', 'home', 'cafe')).toBe(false)
    expect(isModuleEnabled(NOTHING_OFF, 'hotel', 'home', 'hotel')).toBe(true)
    expect(isModuleEnabled({ hotel: ['home'] }, 'hotel', 'home', 'hotel')).toBe(false)
    // A restaurant's Today is its till's sales, like a cafe's.
    expect(isModuleEnabled(NOTHING_OFF, 'restaurant', 'home', 'restaurant')).toBe(true)
    expect(isModuleEnabled({ restaurant: ['home'] }, 'restaurant', 'home', 'restaurant')).toBe(false)
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'home', 'nightclub')).toBe(false)
  })
})
