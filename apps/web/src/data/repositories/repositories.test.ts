import { describe, expect, it } from 'vitest'

import type { ModuleStatesResponse, OrganizationResponse, OverviewResponse, TradingDayResponse } from '../api/types'
import { disabledModulesOf, hasServerSwitch } from './entitlements'
import { groupPerformanceOf, groupPeriods } from './group'
import { businessDayOf, organizationDetailOf, organizationViewOf } from './organization'
import { cataloguePeriods, productsOf, tradingDayViewOf } from './sales'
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

describe('the catalogue with its sales', () => {
  it('reads the last completed days and the same number before, never the day that is trading', () => {
    expect(cataloguePeriods('2026-12-09', 28)).toEqual({
      current: { from: '2026-11-11', to: '2026-12-08' },
      previous: { from: '2026-10-14', to: '2026-11-10' },
    })
    // Across a month and a year end.
    expect(cataloguePeriods('2027-01-01', 1)).toEqual({
      current: { from: '2026-12-31', to: '2026-12-31' },
      previous: { from: '2026-12-30', to: '2026-12-30' },
    })
  })

  const ARTICLES = [
    { id: 'espresso', articleGroupId: 'coffee', name: 'Espresso', price: { amount: 180, currency: 'EUR' } },
    { id: 'beer', articleGroupId: 'beer', name: 'Točeno pivo 0,5', price: { amount: 380, currency: 'EUR' } },
    { id: 'tea', articleGroupId: 'gone', name: 'Čaj', price: { amount: 200, currency: 'EUR' } },
  ]
  const GROUPS = [
    { id: 'coffee', name: 'Kava' },
    { id: 'beer', name: 'Pivo' },
  ]

  it('lists every product of the price list with what it sold, the most sold first', () => {
    const products = productsOf(
      ARTICLES,
      GROUPS,
      [
        { articleId: 'beer', currency: 'EUR', quantity: 310, sales: 92000 },
        { articleId: 'espresso', currency: 'EUR', quantity: 120, sales: 16920 },
        // Sold in the period and since taken off the price list: not a row.
        { articleId: 'removed', currency: 'EUR', quantity: 5, sales: 1000 },
      ],
      [{ articleId: 'espresso', currency: 'EUR', quantity: 90, sales: 12690 }],
    )

    expect(products).toEqual([
      { id: 'beer', name: 'Točeno pivo 0,5', category: 'Pivo', price: 3.8, qty: 310, revenue: 920, previousQty: 0 },
      { id: 'espresso', name: 'Espresso', category: 'Kava', price: 1.8, qty: 120, revenue: 169.2, previousQty: 90 },
      // Never sold, and its group is not in the list: still on the price list.
      { id: 'tea', name: 'Čaj', category: '', price: 2, qty: 0, revenue: 0, previousQty: 0 },
    ])
  })

  it('does not add sales in another currency to a product priced in euros', () => {
    const [espresso] = productsOf([ARTICLES[0]!], GROUPS, [{ articleId: 'espresso', currency: 'USD', quantity: 7, sales: 900 }], [])
    expect(espresso).toMatchObject({ qty: 0, revenue: 0 })
  })
})

describe('the group\'s figures', () => {
  it('covers the last completed days and as many before, never today', () => {
    expect(groupPeriods('2026-12-09', 28)).toEqual({
      current: { from: '2026-11-11', to: '2026-12-08' },
      previous: { from: '2026-10-14', to: '2026-11-10' },
    })
    expect(groupPeriods('2027-01-01', 7)).toEqual({
      current: { from: '2026-12-25', to: '2026-12-31' },
      previous: { from: '2026-12-18', to: '2026-12-24' },
    })
  })

  const line = (id: string, revenue: number, currency = 'EUR') => ({ businessUnit: { id }, totals: [{ currency, revenue, expenses: 0, result: revenue }] })
  const CURRENT: OverviewResponse = { businessUnits: [line('club', 1250050), line('lobby', 900476), { businessUnit: { id: 'hotel' }, totals: [] }] }
  const PREVIOUS: OverviewResponse = { businessUnits: [line('club', 1000000)] }
  const periods = groupPeriods('2026-12-09', 28)
  const view = groupPerformanceOf(ORGANIZATION, CURRENT, PREVIOUS, periods, 28, new Date('2026-12-09T10:00:00.000Z'))

  it('gives every venue of the organization its revenue, in the organization\'s order, zero where nothing was posted', () => {
    expect(view.units.map((unit) => [unit.unitId, unit.current.revenue, unit.previous.revenue])).toEqual([
      ['club', 12500.5, 10000],
      ['hotel', 0, 0],
      ['lobby', 9004.76, 0],
    ])
    expect(view.units.find((unit) => unit.unitId === 'lobby')).toMatchObject({ companyId: 'le-hotels', industry: 'cafe', parentUnitId: 'hotel', city: null })
    expect(view.units.find((unit) => unit.unitId === 'club')).not.toHaveProperty('parentUnitId')
  })

  it('adds the venues up to their companies and the group, to the cent', () => {
    expect(view.companies).toEqual([
      { id: 'le-bars', name: 'Barovi d.o.o.', unitIds: ['club'], current: { revenue: 12500.5 }, previous: { revenue: 10000 } },
      { id: 'le-hotels', name: 'Hoteli d.o.o.', unitIds: ['hotel', 'lobby'], current: { revenue: 9004.76 }, previous: { revenue: 0 } },
    ])
    expect(view.group).toEqual({ id: 'tenant-1', name: 'Grupa Dunav', current: { revenue: 21505.26 }, previous: { revenue: 10000 } })
    expect(view.period.days).toBe(28)
    expect([view.period.from.getMonth(), view.period.from.getDate(), view.period.to.getDate()]).toEqual([10, 11, 8])
    expect([view.period.previousFrom.getMonth(), view.period.previousFrom.getDate(), view.period.previousTo.getDate()]).toEqual([9, 14, 10])
  })

  it('does not add figures in another currency to a group shown in euros', () => {
    const dollars = groupPerformanceOf(ORGANIZATION, { businessUnits: [line('club', 5000, 'USD')] }, { businessUnits: [] }, periods, 28, new Date())
    expect(dollars.group.current.revenue).toBe(0)
  })

  it('leaves out a venue that is closed, and a company without venues', () => {
    const closed: OrganizationResponse = {
      ...ORGANIZATION,
      businessUnits: ORGANIZATION.businessUnits.map((unit) => (unit.id === 'club' ? { ...unit, isActive: false } : unit)),
    }
    const without = groupPerformanceOf(closed, CURRENT, PREVIOUS, periods, 28, new Date())
    expect(without.units.map((unit) => unit.unitId)).toEqual(['hotel', 'lobby'])
    expect(without.companies.map((company) => company.id)).toEqual(['le-hotels'])
  })
})
