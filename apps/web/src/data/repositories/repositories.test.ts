import { describe, expect, it } from 'vitest'

import type { ModuleStatesResponse, OrganizationResponse, TradingDayResponse } from '../api/types'
import { disabledModulesOf, hasServerSwitch } from './entitlements'
import { businessDayOf, organizationDetailOf, organizationViewOf } from './organization'
import { tradingDayViewOf } from './sales'
import { ownerPersonaOf } from './users'

/**
 * What the repositories make of the API's answers. The requests themselves are
 * not made here: these are the pure steps from an answer to the shape a screen reads.
 */

/** An answer of GET /v1/organization, in the order the API sends it. */
const ORGANIZATION: OrganizationResponse = {
  group: { id: 'tenant-1', name: 'Grupa Dunav' },
  legalEntities: [
    { id: 'le-bars', name: 'Barovi d.o.o.', oib: '12345678903', isActive: true },
    { id: 'le-hotels', name: 'Hoteli d.o.o.', oib: '18683136487', isActive: true },
  ],
  businessUnits: [
    { id: 'club', legalEntityId: 'le-bars', parentUnitId: null, name: 'Noćni klub Aurora', industry: 'nightclub', city: 'Osijek', address: 'Županijska 12', businessDayStartHour: 18, isActive: true },
    { id: 'hotel', legalEntityId: 'le-hotels', parentUnitId: null, name: 'Hotel Dunav', industry: 'hotel', city: null, address: null, businessDayStartHour: 0, isActive: true },
    { id: 'lobby', legalEntityId: 'le-hotels', parentUnitId: 'hotel', name: 'Lobby bar', industry: 'cafe', city: null, address: null, businessDayStartHour: 6, isActive: true },
  ],
}

describe('organizationViewOf', () => {
  it('builds the tree the shell reads: group, companies, units, outlets, parents first', () => {
    expect(organizationViewOf(ORGANIZATION).nodes).toEqual([
      { id: 'tenant-1', kind: 'group', name: 'Grupa Dunav', parentId: null },
      { id: 'le-bars', kind: 'company', name: 'Barovi d.o.o.', parentId: 'tenant-1' },
      { id: 'club', kind: 'unit', name: 'Noćni klub Aurora', parentId: 'le-bars', industry: 'nightclub', city: 'Osijek' },
      { id: 'le-hotels', kind: 'company', name: 'Hoteli d.o.o.', parentId: 'tenant-1' },
      { id: 'hotel', kind: 'unit', name: 'Hotel Dunav', parentId: 'le-hotels', industry: 'hotel', city: undefined },
      { id: 'lobby', kind: 'outlet', name: 'Lobby bar', parentId: 'hotel', industry: 'cafe', city: undefined },
    ])
  })

  it('is the group alone for an organization that has set nothing up', () => {
    const empty: OrganizationResponse = { group: ORGANIZATION.group, legalEntities: [], businessUnits: [] }
    expect(organizationViewOf(empty).nodes).toEqual([{ id: 'tenant-1', kind: 'group', name: 'Grupa Dunav', parentId: null }])
  })
})

describe('businessDayOf', () => {
  it('names midnight to midnight as the calendar day, and any other start as 24 hours from it', () => {
    expect(businessDayOf(0)).toEqual({ startHour: 0, endHour: 24 })
    expect(businessDayOf(18)).toEqual({ startHour: 18, endHour: 18 })
  })
})

describe('organizationDetailOf', () => {
  const detail = organizationDetailOf(ORGANIZATION, new Map([['club', 7]]))

  it('keeps what the server holds and leaves the rest out', () => {
    expect(detail.group).toEqual({ id: 'tenant-1', name: 'Grupa Dunav' })
    // A legal entity has no city.
    expect(detail.companies).toEqual([
      { id: 'le-bars', name: 'Barovi d.o.o.' },
      { id: 'le-hotels', name: 'Hoteli d.o.o.' },
    ])
    expect(detail.units[0]).toEqual({
      id: 'club',
      name: 'Noćni klub Aurora',
      kind: 'unit',
      industry: 'nightclub',
      companyId: 'le-bars',
      parentUnitId: undefined,
      city: 'Osijek',
      address: 'Županijska 12',
      businessDay: { startHour: 18, endHour: 18 },
      departments: [],
      employees: 7,
      facts: [],
    })
    // Trading hours are not stored, so they are not claimed.
    expect(detail.units[0]).not.toHaveProperty('opens')
    expect(detail.units[0]).not.toHaveProperty('closes')
  })

  it('marks an outlet, and counts nobody where no staff is assigned', () => {
    expect(detail.units[2]).toMatchObject({ id: 'lobby', kind: 'outlet', parentUnitId: 'hotel', companyId: 'le-hotels', employees: 0 })
    expect(detail.units[1]).toMatchObject({ id: 'hotel', kind: 'unit', city: undefined, address: undefined })
  })
})

describe('module switches', () => {
  const states = (catalog: boolean): ModuleStatesResponse => ({
    modules: [
      { key: 'financial', alwaysOn: true, enabled: true, dependsOn: [] },
      { key: 'org', alwaysOn: true, enabled: true, dependsOn: ['financial'] },
      { key: 'catalog', alwaysOn: false, enabled: catalog, dependsOn: ['org', 'financial'] },
    ],
  })

  it('knows which screen modules the server can switch', () => {
    expect(hasServerSwitch('menu')).toBe(true)
    expect(hasServerSwitch('inventory')).toBe(false)
    // A name that every object has must not count as a module.
    expect(hasServerSwitch('toString')).toBe(false)
  })

  it('reports the menu as off where the catalog is off, and nothing where it is on', () => {
    expect(
      disabledModulesOf(
        new Map([
          ['club', states(true)],
          ['hotel', states(false)],
        ]),
      ),
    ).toEqual({ club: [], hotel: ['menu'] })
  })
})

describe('ownerPersonaOf', () => {
  it('makes the signed-in user the owner at the group', () => {
    expect(ownerPersonaOf({ userId: 'user-1', email: 'ana@example.com' }, ORGANIZATION.group)).toEqual({
      id: 'user-1',
      label: 'Owner',
      name: 'ana@example.com',
      summary: 'Owner at Grupa Dunav',
      grants: [{ roleId: 'owner', at: 'tenant-1' }],
      landing: { kind: 'group' },
    })
  })
})

describe('a home screen that needs a backend module', () => {
  const states = (on: string[]): ModuleStatesResponse => ({
    modules: ['catalog', 'till'].map((key) => ({ key, alwaysOn: false, enabled: on.includes(key), dependsOn: [] })),
  })

  it('is off for a cafe whose till is off, and nobody else\'s business', () => {
    const disabled = disabledModulesOf(
      new Map([
        ['selling', states(['catalog', 'till'])],
        ['closed-till', states(['catalog'])],
        ['hotel', states([])],
      ]),
      new Map([
        ['selling', 'cafe'],
        ['closed-till', 'cafe'],
        ['hotel', 'hotel'],
      ]),
    )
    expect(disabled).toEqual({ selling: [], 'closed-till': ['home'], hotel: ['menu'] })
  })
})

describe('tradingDayViewOf', () => {
  const figures = (sales: number, transactions: number, items: number) => ({ sales, transactions, items })
  const ANSWER: TradingDayResponse = {
    businessDate: '2026-12-08',
    comparableDate: '2026-12-01',
    asOf: '2026-12-08T13:05:00.000Z',
    currencies: [
      {
        currency: 'EUR',
        today: figures(14100, 12, 31),
        comparableSoFar: figures(12050, 10, 25),
        comparableWholeDay: figures(30000, 26, 70),
        hours: [
          { hour: 9, reached: true, today: figures(4100, 4, 9), comparable: figures(3000, 3, 7) },
          { hour: 15, reached: false, today: figures(0, 0, 0), comparable: figures(2550, 2, 5) },
        ],
      },
    ],
  }

  it('keeps the shape the screen was built for, with amounts in whole units for display', () => {
    const view = tradingDayViewOf(ANSWER)

    expect(view.today).toEqual({ revenue: 141, transactions: 12, items: 31 })
    expect(view.comparableSoFar).toEqual({ revenue: 120.5, transactions: 10, items: 25 })
    expect(view.comparableFullDay).toBe(300)
    expect(view.hours).toEqual([
      { hour: 9, revenue: 41, transactions: 4, comparable: 30, imported: true },
      { hour: 15, revenue: 0, transactions: 0, comparable: 25.5, imported: false },
    ])
    // The business date is a calendar day, whatever the browser's time zone.
    expect([view.businessDate.getFullYear(), view.businessDate.getMonth(), view.businessDate.getDate()]).toEqual([2026, 11, 8])
    expect([view.comparableDate.getMonth(), view.comparableDate.getDate()]).toEqual([11, 1])
  })

  it('names the till as the source, as of the moment of the answer, and has no target', () => {
    const view = tradingDayViewOf(ANSWER)
    const asOf = new Date('2026-12-08T13:05:00.000Z')
    expect(view.import).toEqual({ source: 'AIDEA Till', updatedAt: asOf, failed: false, mapped: 1 })
    expect(view.importedThrough).toEqual(asOf)
    expect(view.calculatedAt).toEqual(asOf)
    expect(view.target).toBe(0)
  })

  it('is a day of zeros with no hours when nothing was sold on either day', () => {
    const view = tradingDayViewOf({ ...ANSWER, currencies: [] })
    expect(view.today).toEqual({ revenue: 0, transactions: 0, items: 0 })
    expect(view.comparableSoFar).toEqual({ revenue: 0, transactions: 0, items: 0 })
    expect(view.comparableFullDay).toBe(0)
    expect(view.hours).toEqual([])
  })
})
