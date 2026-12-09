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
  it('opens the two Administration screens that are here and no others', () => {
    expect(access.canOpenAdmin('organization')).toBe(true)
    expect(access.canOpenAdmin('modules')).toBe(true)
    expect(access.canOpenAdmin('users')).toBe(false)
    expect(access.canOpenAdmin('integrations')).toBe(false)
  })

  it('finds no group screen, although the owner role includes them all', () => {
    for (const screen of ['portfolio', 'compare', 'exceptions'] as const) expect(access.canOpenGroup(screen)).toBe(false)
    expect(access.canOpenGroup('company', 'company')).toBe(false)
  })

  it('lands on the first venue that has a screen to show, and on Administration when none has', () => {
    expect(access.home()).toBe('/unit/lobby')
    const nothingToShow = createAccess(OWNER, org, PACKS, { lobby: ['home', 'menu'], cafe: ['home', 'menu'] })
    expect(nothingToShow.home()).toBe('/admin')
  })

  it('finds Today and Menu, and nothing else, at a cafe and at an outlet that is one', () => {
    for (const id of ['lobby', 'cafe']) {
      expect(access.unitLanding(id)).toBe(`/unit/${id}`)
      expect(access.navigation(id).flatMap((group) => group.items.map((item) => item.label))).toEqual(['Today', 'Menu'])
      expect(access.canOpenUnitPath(id, '')).toBe(true)
      expect(access.canOpenUnitPath(id, 'menu')).toBe(true)
      expect(access.canOpenUnitPath(id, 'inventory')).toBe(false)
    }
  })

  it('has no Menu at a cafe whose catalog is switched off', () => {
    const catalogOff = createAccess(OWNER, org, PACKS, { cafe: ['menu'] })
    expect(catalogOff.canOpenUnitPath('cafe', 'menu')).toBe(false)
    expect(catalogOff.canOpenUnitPath('cafe', '')).toBe(true)
  })

  it('can open a hotel at its own address, with nothing in its navigation', () => {
    expect(access.unitLanding('hotel')).toBe('/unit/hotel')
    expect(access.navigation('hotel')).toEqual([])
    expect(access.canOpenUnitPath('hotel', '')).toBe(false)
    expect(access.outletsOf('hotel').map((node) => node.id)).toEqual(['lobby'])
    expect(access.unitLanding('nowhere')).toBeNull()
  })

  it('has no Today at a cafe whose till is switched off', () => {
    const tillOff = createAccess(OWNER, org, PACKS, { cafe: ['home'] })
    expect(tillOff.canOpenUnitPath('cafe', '')).toBe(false)
    // The price list is the catalog's, so Menu is still there, and is where the venue opens.
    expect(tillOff.navigation('cafe').flatMap((group) => group.items.map((item) => item.label))).toEqual(['Menu'])
    expect(tillOff.unitLanding('cafe')).toBe('/unit/cafe/menu')
    // Another cafe is not affected.
    expect(tillOff.canOpenUnitPath('lobby', '')).toBe(true)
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
  it('shows a module with a server switch as enabled or available, and every other as planned', () => {
    const modules = modulesOfPack(PACKS.cafe).map((entry) => entry.module)
    expect(modules).toContain('menu')

    expect(moduleState(NOTHING_OFF, 'cafe', 'menu')).toBe('enabled')
    expect(moduleState({ cafe: ['menu'] }, 'cafe', 'menu')).toBe('available')
    // Switched off for one unit says nothing about another.
    expect(moduleState({ cafe: ['menu'] }, 'lobby', 'menu')).toBe('enabled')

    for (const module of modules.filter((entry) => entry !== 'menu')) {
      expect(moduleState(NOTHING_OFF, 'cafe', module)).toBe('planned')
    }
  })

  it('keeps a screen out of the navigation until it is here for that application, even when its switch is on', () => {
    expect(moduleState(NOTHING_OFF, 'unit', 'menu')).toBe('enabled')
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'menu', 'cafe')).toBe(true)
    // A restaurant's Menu and a night club's Bar menu are other screens, and they have not moved.
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'menu', 'restaurant')).toBe(false)
    expect(isModuleEnabled(NOTHING_OFF, 'unit', 'menu', 'nightclub')).toBe(false)
  })

  it('has a home screen for the applications whose home is here, while the module behind it is on', () => {
    expect(isModuleEnabled(NOTHING_OFF, 'cafe', 'home', 'cafe')).toBe(true)
    expect(isModuleEnabled({ cafe: ['home'] }, 'cafe', 'home', 'cafe')).toBe(false)
    for (const industry of ['hotel', 'restaurant', 'nightclub'] as const) {
      expect(isModuleEnabled(NOTHING_OFF, 'unit', 'home', industry)).toBe(false)
    }
  })
})
