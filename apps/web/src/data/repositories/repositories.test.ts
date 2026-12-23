import { describe, expect, it } from 'vitest'

import { ApiError } from '../api/http'
import type { GuestBillResponse, HandoverNoteResponse, MeResponse, ModuleStatesResponse, OrganizationResponse, OverviewResponse, ReservationResponse, RoomBoardEntryResponse, SalesResponse, StayGuestResponse, TaskResponse, TradingDayResponse, UserGrantResponse, UserResponse } from '../api/types'
import { asDeskOperator, forgetDeskOperators } from './desk'
import { disabledModulesOf, hasServerSwitch } from './entitlements'
import { withSentences } from './errors'
import { foundItemViewOf } from './found-items'
import { groupPerformanceOf, groupPeriods } from './group'
import { bookingOptionsViewOf, frontDeskViewOf, guestBillViewOf, guestOptionsViewOf, hotelRevenueViewOf, hotelTodayViewOf, housekeepingBoardViewOf, nightlyRateOf, reservationViewOf, roomDetailViewOf, roomViewsOf, stayGuestsViewOf, stayInvoiceViewOf } from './hotel'
import { adjustmentLabel, basisPointsOf, billSetupViewOf, hotelSetupViewOf, minorUnitsOf, taxRatesLabel } from './hotel-setup'
import { businessDayOf, organizationDetailOf, organizationViewOf } from './organization'
import { floorPlanViewOf, rowsLayout, tableBillViewOf } from './restaurant'
import { cataloguePeriods, categoryBreakdownOf, productsOf, salesHeatmapOf, salesOverviewOf, servicePeriodBreakdownOf, servicePeriodsOfDay, tradingDayViewOf } from './sales'
import { describeFailure } from './session'
import { dueWithinLabel, handoverListViewOf, requestTypeViewOf, taskDepartmentsOf, taskViewOf, unreadHandoversOf } from './tasks'
import { personaOf, userAccountViewOf, usersViewOf } from './users'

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
    expect(hasServerSwitch('toString', 'hotel')).toBe(false)
  })

  it('knows a hotel\'s reservations from a restaurant\'s', () => {
    expect(hasServerSwitch('reservations', 'hotel')).toBe(true)
    expect(hasServerSwitch('rooms', 'hotel')).toBe(true)
    expect(hasServerSwitch('front-desk', 'hotel')).toBe(true)
    expect(hasServerSwitch('front-desk', 'restaurant')).toBe(false)
    // The same name in another application is another module, with no backend yet.
    expect(hasServerSwitch('reservations', 'restaurant')).toBe(false)
    expect(hasServerSwitch('reservations')).toBe(false)
    // What means the same everywhere is switched everywhere.
    expect(hasServerSwitch('menu', 'hotel')).toBe(true)
    expect(hasServerSwitch('menu', 'restaurant')).toBe(true)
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

describe('personaOf', () => {
  const session = { userId: 'user-1', email: 'ana@example.com' }
  const me = (...grants: MeResponse['grants']): MeResponse => ({ userId: 'user-1', tenantId: 'tenant-1', name: null, staffMember: null, grants })

  it('makes an owner at the group of a user who holds that role', () => {
    expect(personaOf(session, me({ id: 'g1', roleId: 'owner', at: 'tenant-1', withOutlets: false }), ORGANIZATION)).toEqual({
      id: 'user-1',
      label: 'Owner',
      name: 'ana@example.com',
      summary: 'Owner at Grupa Dunav',
      grants: [{ roleId: 'owner', at: 'tenant-1' }],
      landing: { kind: 'group' },
    })
  })

  it('names each role at its place, a company and a venue with its outlets among them', () => {
    const persona = personaOf(
      session,
      me({ id: 'g1', roleId: 'general-manager', at: 'hotel', withOutlets: true }, { id: 'g2', roleId: 'finance', at: 'le-bars', withOutlets: false }),
      ORGANIZATION,
    )

    expect(persona.label).toBe('General Manager')
    expect(persona.summary).toBe('General Manager at Hotel Dunav and its outlets; Finance at Barovi d.o.o.')
    expect(persona.grants).toEqual([
      { roleId: 'general-manager', at: 'hotel', withOutlets: true },
      { roleId: 'finance', at: 'le-bars' },
    ])
  })

  it('keeps a role the screens do not know, so that it opens nothing and is still named', () => {
    const persona = personaOf(session, me({ id: 'g1', roleId: 'till-device', at: 'club', withOutlets: false }), ORGANIZATION)

    expect([persona.label, persona.summary]).toEqual(['Till device', 'Till device at Noćni klub Aurora'])
    expect(persona.grants).toEqual([{ roleId: 'till-device', at: 'club' }])
  })

  it('calls the user by the name on their profile, when an owner has given one', () => {
    const named = { ...me({ id: 'g1', roleId: 'front-office', at: 'hotel', withOutlets: false }), name: 'Ana Kovač' }

    expect(personaOf(session, named, ORGANIZATION).name).toBe('Ana Kovač')
  })

  it('says so when the user holds nothing', () => {
    expect(personaOf(session, me(), ORGANIZATION)).toMatchObject({ label: 'No role', summary: 'No role in this organization', grants: [] })
  })
})

describe('what a person is told when the organization cannot be loaded', () => {
  it('names the two causes they can act on, and is calm about the rest', () => {
    // Signed in, may enter, and holds no role: the server refuses the organization tree itself.
    expect(describeFailure(new ApiError(403, 'not_permitted', { permission: 'unit.open' }))).toBe('This account can sign in but holds no role in the organization yet. Ask an owner to give it one.')
    expect(describeFailure(new ApiError(403, 'forbidden'))).toBe('This account has no access to an organization.')
    expect(describeFailure(new ApiError(500, 'internal'))).toBe('Nothing was lost. Try again.')
  })
})

describe('the users of Administration', () => {
  const grant = (over: Partial<UserGrantResponse> = {}): UserGrantResponse => ({ id: 'g1', userId: 'u1', roleId: 'front-office', at: 'hotel', withOutlets: false, grantedAt: '2026-12-14T08:00:00.000Z', revokedAt: null, ...over })

  it('calls a user by their name, else by the address they were added with, else says nobody named them', () => {
    const user = (name: string | null, email: string | null): UserResponse => ({ userId: 'u1', name, email, staffMember: null, grants: [] })

    expect(userAccountViewOf(user('Ana Kovač', 'ana@example.com'))).toEqual({ id: 'u1', name: 'Ana Kovač', givenName: 'Ana Kovač', email: 'ana@example.com', grants: [] })
    expect(userAccountViewOf(user(null, 'ana@example.com'))).toEqual({ id: 'u1', name: 'ana@example.com', email: 'ana@example.com', grants: [] })
    expect(userAccountViewOf(user(null, null))).toEqual({ id: 'u1', name: 'Unnamed user', grants: [] })
  })

  it('keeps each grant with its own id, the staff member, and the roles on offer in the server\'s order', () => {
    const view = usersViewOf({
      roles: ['owner', 'front-office', 'till-device'],
      users: [{ userId: 'u1', name: 'Ana', email: null, staffMember: { id: 's1', name: 'Ana K.' }, grants: [grant(), grant({ id: 'g2', roleId: 'general-manager', withOutlets: true })] }],
    })

    expect(view.roleIds).toEqual(['owner', 'front-office', 'till-device'])
    expect(view.users[0]?.staffMember).toEqual({ id: 's1', name: 'Ana K.' })
    expect(view.users[0]?.grants).toEqual([
      { id: 'g1', roleId: 'front-office', at: 'hotel' },
      { id: 'g2', roleId: 'general-manager', at: 'hotel', withOutlets: true },
    ])
  })
})

describe('a tourist tax line of a bill', () => {
  const reservationResponseForTax: ReservationResponse = {
    id: 'res-9',
    businessUnitId: 'hotel',
    code: 'R-00009',
    guestName: 'Ana Anić',
    guestEmail: null,
    guestPhone: null,
    adults: 2,
    children: 2,
    roomTypeId: 'family',
    roomTypeName: 'Family',
    roomId: 'room-301',
    roomNumber: '301',
    arrival: '2026-12-12',
    departure: '2026-12-14',
    nights: 2,
    ratePlanId: 'flexible',
    ratePlanName: 'Flexible',
    rate: { amount: 14396, currency: 'EUR' },
    channel: 'Direct website',
    requests: null,
    status: 'in-house',
    checkedInAt: null,
    checkedOutAt: null,
    history: [],
    changes: [],
  }
  const lineOf = (touristTax: GuestBillResponse['lines'][number]['touristTax']) =>
    guestBillViewOf({
      reservation: { ...reservationResponseForTax, status: 'in-house', checkedInAt: '2026-12-12T14:30:00.000Z' },
      today: '2026-12-12',
      currency: 'EUR',
      nights: 1,
      lines: [{ key: 'tourist-tax:2026-12-12', kind: 'tourist-tax', date: '2026-12-12', department: 'tourist-tax', description: null, amount: 200, bill: 1, touristTax, chargeId: null, removesChargeId: null, reason: null, removed: false }],
      total: 200,
      touristTax: 200,
      paid: 0,
      balance: 200,
      invoices: [],
      cancelledInvoices: [],
      bills: [{ bill: 1, total: 200, paid: 0, balance: 200, invoice: null, touristTax: 200, taxes: [] }],
      byDepartment: [{ department: 'tourist-tax', amount: 200 }],
      chargeableDepartments: [],
    }).lines[0]?.description

  it('says who pays, who pays half, and who pays nothing and why', () => {
    expect(
      lineOf({
        parts: [
          { unitAmount: 133, persons: 1, reduced: false },
          { unitAmount: 67, persons: 1, reduced: true },
        ],
        exempt: [
          { basis: 'child-under-12', persons: 2 },
          { basis: 'disability', persons: 1 },
        ],
      }),
    ).toBe('Tourist tax: 1 full, 1 half, 2 exempt (under 12), 1 exempt (disability)')
    expect(lineOf({ parts: [], exempt: [{ basis: 'work', persons: 1 }] })).toBe('Tourist tax: 1 exempt (work)')
    expect(lineOf({ parts: [{ unitAmount: 133, persons: 2, reduced: false }], exempt: [] })).toBe('Tourist tax, 2 people')
  })
})

describe('the guests of a stay', () => {
  const guest: StayGuestResponse = {
    id: 'g1',
    givenName: 'Ana',
    surname: 'Kovač',
    sex: 'female',
    dateOfBirth: '1988-05-02',
    countryOfBirth: 'HRV',
    cityOfBirth: 'Osijek',
    citizenship: 'HRV',
    countryOfResidence: 'DEU',
    cityOfResidence: 'München',
    residenceAddress: null,
    documentType: 'passport',
    documentNumber: 'P1234567',
    documentErasedAt: null,
    taxExemption: null,
    reports: {
      mode: 'simulated',
      arrival: { status: 'accepted', attempts: 1, error: null, reportedAt: '2026-12-10T14:00:00.000Z' },
      departure: { status: 'pending', attempts: 2, error: 'The register could not be reached.', reportedAt: null },
    },
  }

  it('reads where a guest’s reports stand, and why one is held up', () => {
    const [view] = stayGuestsViewOf({ guests: [guest], expected: 1, missing: 0 }).guests

    expect(view?.simulated).toBe(true)
    expect(view?.arrivalReport).toEqual({ status: 'accepted', attempts: 1 })
    expect(view?.departureReport).toEqual({ status: 'pending', attempts: 2, error: 'The register could not be reached.' })
  })

  it('reads a guest with a name to call them by and a date of birth as a calendar date', () => {
    const view = stayGuestsViewOf({ guests: [guest], expected: 2, missing: 1 })

    expect([view.expected, view.missing]).toEqual([2, 1])
    expect(view.guests[0]).toMatchObject({ id: 'g1', name: 'Ana Kovač', citizenship: 'HRV', documentNumber: 'P1234567' })
    const born = view.guests[0]?.dateOfBirth
    expect([born?.getFullYear(), born?.getMonth(), born?.getDate()]).toEqual([1988, 4, 2])
    expect(view.guests[0]).not.toHaveProperty('taxExemption')
    expect(view.guests[0]).not.toHaveProperty('residenceAddress')
  })

  it('leaves out a document number that was erased, and keeps the basis of an exemption', () => {
    const view = stayGuestsViewOf({ guests: [{ ...guest, documentNumber: null, documentErasedAt: '2026-12-12T08:00:00.000Z', taxExemption: 'work' }], expected: 1, missing: 0 })

    expect(view.guests[0]).not.toHaveProperty('documentNumber')
    expect(view.guests[0]?.taxExemption).toBe('work')
  })

  it('names the countries, Croatia first and the rest by name, and words the closed lists', () => {
    const options = guestOptionsViewOf({
      countries: [
        { code: 'AUT', alpha2: 'AT' },
        { code: 'DEU', alpha2: 'DE' },
        { code: 'HRV', alpha2: 'HR' },
        { code: 'ALB', alpha2: 'AL' },
      ],
      sexes: ['female', 'male'],
      documentTypes: ['identity-card', 'passport', 'other'],
      taxExemptions: ['disability', 'work'],
    })

    expect(options.countries).toEqual([
      { code: 'HRV', name: 'Croatia' },
      { code: 'ALB', name: 'Albania' },
      { code: 'AUT', name: 'Austria' },
      { code: 'DEU', name: 'Germany' },
    ])
    expect(options.documentTypes.map((entry) => entry.label)).toEqual(['Identity card', 'Passport', 'Another identity document'])
    expect(options.taxExemptions).toEqual([
      { value: 'disability', label: 'Disability of 70 % or more' },
      { value: 'work', label: 'Staying for work' },
    ])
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
    // A hotel's Today is its accommodation's, and its Tasks and Maintenance have a switch of their own. A cafe's Analytics goes with its till.
    expect(disabled).toEqual({ selling: [], 'closed-till': ['analytics', 'home'], hotel: ['menu', 'front-desk', 'reservations', 'rooms', 'housekeeping', 'revenue', 'tasks', 'maintenance', 'home'] })
  })

  it('reports a hotel\'s reservations and rooms as on where accommodation is on, and never lists them for a restaurant, whose Today and Analytics follow its till', () => {
    const of = (on: string[]): ModuleStatesResponse => ({
      modules: ['catalog', 'accommodation'].map((key) => ({ key, alwaysOn: false, enabled: on.includes(key), dependsOn: [] })),
    })
    const disabled = disabledModulesOf(
      new Map([
        ['hotel', of(['accommodation'])],
        ['restaurant', of(['catalog'])],
      ]),
      new Map([
        ['hotel', 'hotel'],
        ['restaurant', 'restaurant'],
      ]),
    )
    // No table service among them either, so the restaurant's Floor is off too; no tasks, so the hotel's Tasks and Maintenance are.
    // Neither is ever listed for the restaurant, where the screens have not moved.
    expect(disabled).toEqual({ hotel: ['menu', 'tasks', 'maintenance'], restaurant: ['analytics', 'floor', 'home'] })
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
      { id: 'beer', name: 'Točeno pivo 0,5', category: 'Pivo', price: 3.8, qty: 310, revenue: 920, previousQty: 0, previousRevenue: 0 },
      { id: 'espresso', name: 'Espresso', category: 'Kava', price: 1.8, qty: 120, revenue: 169.2, previousQty: 90, previousRevenue: 126.9 },
      // Never sold, and its group is not in the list: still on the price list.
      { id: 'tea', name: 'Čaj', category: '', price: 2, qty: 0, revenue: 0, previousQty: 0, previousRevenue: 0 },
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

  const line = (id: string, revenue: number, currency = 'EUR') => ({ businessUnit: { id }, totals: [{ currency, revenue, expenses: 0, result: revenue }], roomNights: null })
  const CURRENT: OverviewResponse = {
    businessUnits: [line('club', 1250050), line('lobby', 900476), { businessUnit: { id: 'hotel' }, totals: [], roomNights: { stayed: 420, available: 672 } }],
  }
  const PREVIOUS: OverviewResponse = { businessUnits: [line('club', 1000000), { businessUnit: { id: 'hotel' }, totals: [], roomNights: { stayed: 0, available: 0 } }] }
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

  it('gives a venue with rooms its occupancy in each period, and no other venue any', () => {
    // 420 of 672 room nights stayed; before, there were no rooms to sell, which is no figure rather than 0%.
    expect(view.units.find((unit) => unit.unitId === 'hotel')?.utilization).toEqual({ value: 0.625, previous: null })
    expect(view.units.find((unit) => unit.unitId === 'club')).not.toHaveProperty('utilization')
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

describe('a hotel\'s reservations and rooms, as the screens read them', () => {
  const reservation: ReservationResponse = {
    id: 'res-1',
    businessUnitId: 'hotel',
    code: 'R-00042',
    guestName: 'Ana Anić',
    guestEmail: null,
    guestPhone: null,
    adults: 2,
    children: 0,
    roomTypeId: 'double',
    roomTypeName: 'Standard Double',
    roomId: 'room-101',
    roomNumber: '101',
    arrival: '2026-12-12',
    departure: '2026-12-14',
    nights: 2,
    ratePlanId: 'half-board',
    ratePlanName: 'Half board',
    rate: { amount: 14396, currency: 'EUR' },
    channel: 'Direct website',
    requests: null,
    status: 'confirmed',
    checkedInAt: null,
    checkedOutAt: null,
    history: [{ status: 'confirmed', at: '2026-12-10T09:00:00.000Z', by: 'user-1', note: null }],
    changes: [],
  }

  it('says how a stay was changed: its dates with the rooms, and what of the guest was corrected, never the values', () => {
    const view = reservationViewOf({
      ...reservation,
      changes: [
        { kind: 'dates', at: '2026-12-11T08:00:00.000Z', by: 'user-1', from: { arrival: '2026-12-12', departure: '2026-12-14', room: '101' }, to: { arrival: '2026-12-13', departure: '2026-12-16', room: '102' } },
        { kind: 'guest', at: '2026-12-11T08:05:00.000Z', by: 'user-2', fields: ['guestName', 'guestPhone', 'adults', 'requests'] },
        {
          kind: 'terms',
          at: '2026-12-11T09:00:00.000Z',
          by: 'user-2',
          from: { roomType: 'Double', ratePlan: 'Flexible rate', room: '101', rate: { amount: 11800, currency: 'EUR' } },
          to: { roomType: 'Family', ratePlan: 'Half board', room: '201', rate: { amount: 24156, currency: 'EUR' } },
        },
      ],
    })
    expect(view.changes).toEqual([
      {
        kind: 'dates',
        at: new Date('2026-12-11T08:00:00.000Z'),
        by: 'user-1',
        from: { arrival: new Date(2026, 11, 12), departure: new Date(2026, 11, 14), room: '101' },
        to: { arrival: new Date(2026, 11, 13), departure: new Date(2026, 11, 16), room: '102' },
      },
      { kind: 'guest', at: new Date('2026-12-11T08:05:00.000Z'), by: 'user-2', fields: ['name', 'phone', 'adults', 'note'] },
      // The price of a night in whole currency units, as the screens show money.
      {
        kind: 'terms',
        at: new Date('2026-12-11T09:00:00.000Z'),
        by: 'user-2',
        from: { roomType: 'Double', ratePlan: 'Flexible rate', room: '101', rate: 118 },
        to: { roomType: 'Family', ratePlan: 'Half board', room: '201', rate: 241.56 },
      },
    ])
    expect(reservationViewOf(reservation).changes).toEqual([])
  })

  it('turns a reservation\'s price into whole currency units and its dates into local days', () => {
    const view = reservationViewOf(reservation)
    expect(view.rate).toBe(143.96)
    // Local midnights: the screens compare them with the reader's own days.
    expect([view.arrival.getFullYear(), view.arrival.getMonth(), view.arrival.getDate(), view.arrival.getHours()]).toEqual([2026, 11, 12, 0])
    expect(view.departure.getDate()).toBe(14)
    expect(view.history).toEqual([{ status: 'confirmed', at: new Date('2026-12-10T09:00:00.000Z'), by: 'user-1' }])
    // What the server does not hold is absent, not empty.
    expect('guestEmail' in view).toBe(false)
    expect('requests' in view).toBe(false)
    expect('balance' in view).toBe(false)
    expect('checkedInAt' in view).toBe(false)
  })

  it('reads the moments of a stay once the guest has come and gone', () => {
    const gone = reservationViewOf({ ...reservation, status: 'checked-out', checkedInAt: '2026-12-12T14:30:00.000Z', checkedOutAt: '2026-12-14T08:15:00.000Z' })
    expect(gone.status).toBe('checked-out')
    expect(gone.checkedInAt).toEqual(new Date('2026-12-12T14:30:00.000Z'))
    expect(gone.checkedOutAt).toEqual(new Date('2026-12-14T08:15:00.000Z'))
  })

  const hold = (reservationId: string, guestName: string, arrival: string, departure: string, status: 'confirmed' | 'in-house' = 'confirmed') => ({
    reservationId,
    code: `R-${reservationId}`,
    guestName,
    arrival,
    departure,
    status,
  })
  const room = (number: string, overrides: Partial<RoomBoardEntryResponse> = {}): RoomBoardEntryResponse => ({
    id: `room-${number}`,
    number,
    floor: 1,
    roomTypeId: 'double',
    roomTypeName: 'Standard Double',
    isActive: true,
    status: 'clean',
    housekeepingStatus: 'clean',
    outOfOrder: null,
    guest: null,
    next: null,
    ...overrides,
  })

  it('reads a room with its status, the guest in it and who is due next', () => {
    const rooms = roomViewsOf({
      today: '2026-12-10',
      rooms: [
        room('101', { status: 'occupied', guest: hold('1', 'Ana Anić', '2026-12-08', '2026-12-12', 'in-house'), next: hold('2', 'Ivo Ivić', '2026-12-12', '2026-12-13') }),
        // Due today, and due yesterday and not come: both are "arriving today" for the desk.
        room('102', { next: hold('3', 'Danas', '2026-12-10', '2026-12-11') }),
        room('103', { status: 'dirty', housekeepingStatus: 'dirty', next: hold('4', 'Kasni', '2026-12-09', '2026-12-11') }),
        room('104', { status: 'out-of-order', outOfOrder: { since: '2026-12-09T08:00:00.000Z', reason: 'Leak', by: 'user-1' } }),
        room('105'),
      ],
    })
    expect(rooms[0]).toMatchObject({ number: '101', typeName: 'Standard Double', status: 'occupied', guest: { guestName: 'Ana Anić' }, nextArrival: { guestName: 'Ivo Ivić' } })
    expect(rooms[0]?.guest?.departure.getDate()).toBe(12)
    expect('arrivingToday' in (rooms[0] ?? {})).toBe(false)
    expect(rooms[1]?.arrivingToday).toEqual({ reservationId: '3', guestName: 'Danas' })
    expect(rooms[2]).toMatchObject({ status: 'dirty', arrivingToday: { guestName: 'Kasni' } })
    // Who set it out of order is a user's id and stays on the server's side of the view.
    expect(rooms[3]).toMatchObject({ status: 'out-of-order', outOfOrder: { since: new Date('2026-12-09T08:00:00.000Z'), reason: 'Leak' } })
    expect(rooms[4]).toEqual({ id: 'room-105', number: '105', floor: 1, typeId: 'double', typeName: 'Standard Double', status: 'clean' })
  })

  it('reads one room with its stays as local days', () => {
    const detail = roomDetailViewOf({
      today: '2026-12-10',
      room: room('101', { status: 'dirty', housekeepingStatus: 'dirty' }),
      stays: [{ reservationId: 'res-9', code: 'R-00009', guestName: 'Bila', arrival: '2026-12-08', departure: '2026-12-10', status: 'checked-out' }],
    })
    expect(detail.status).toBe('dirty')
    expect(detail.stays).toEqual([{ reservationId: 'res-9', code: 'R-00009', guestName: 'Bila', arrival: new Date(2026, 11, 8), departure: new Date(2026, 11, 10), status: 'checked-out' }])
  })

  it('reads the front desk: who is due, in and due out, and how full the house is', () => {
    const inHouse = { ...reservation, id: 'res-2', status: 'in-house' as const, checkedInAt: '2026-12-09T15:00:00.000Z' }
    const desk = frontDeskViewOf({
      today: '2026-12-10',
      arrivals: [reservation],
      inHouse: [inHouse],
      departures: [inHouse],
      checkedInToday: 3,
      checkedOutToday: 2,
      rooms: { total: 24, ready: 9, occupied: 11, outOfOrder: 2 },
    })
    expect(desk.date).toEqual(new Date(2026, 11, 10))
    expect(desk.arrivals.map((entry) => entry.id)).toEqual(['res-1'])
    expect(desk.inHouse[0]).toMatchObject({ id: 'res-2', status: 'in-house', rate: 143.96 })
    expect(desk.counts).toEqual({ arrivalsDue: 1, arrived: 3, departuresDue: 1, departed: 2, inHouse: 1, roomsReady: 9 })
    // Of the rooms that can be let: eleven of twenty-two.
    expect(desk.rooms).toEqual({ total: 24, occupied: 11, outOfOrder: 2, occupancy: 0.5 })
    // A hotel with every room out of order does not divide by nothing.
    expect(frontDeskViewOf({ today: '2026-12-10', arrivals: [], inHouse: [], departures: [], checkedInToday: 0, checkedOutToday: 0, rooms: { total: 2, ready: 0, occupied: 0, outOfOrder: 2 } }).rooms.occupancy).toBe(0)
  })

  it('reads a guest\'s bill: amounts with VAT in whole currency units, lines named for a reader', () => {
    const CHARGE = '550e8400-e29b-41d4-a716-446655440000'
    const REMOVAL = '550e8400-e29b-41d4-a716-446655440001'
    const line = (overrides: Partial<GuestBillResponse['lines'][number]>): GuestBillResponse['lines'][number] => ({
      key: 'night:2026-12-12',
      kind: 'night',
      date: '2026-12-12',
      department: 'room',
      description: null,
      amount: 14396,
      bill: 1,
      touristTax: null,
      chargeId: null,
      removesChargeId: null,
      reason: null,
      removed: false,
      ...overrides,
    })
    const answer: GuestBillResponse = {
      reservation: { ...reservation, status: 'in-house', checkedInAt: '2026-12-12T14:30:00.000Z' },
      today: '2026-12-12',
      currency: 'EUR',
      nights: 1,
      lines: [
        line({}),
        line({ key: 'tourist-tax:2026-12-12', kind: 'tourist-tax', department: 'tourist-tax', amount: 266, touristTax: { parts: [{ unitAmount: 133, persons: 2, reduced: false }], exempt: [] } }),
        line({ key: `charge:${CHARGE}`, kind: 'charge', department: 'minibar', description: 'Two beers', amount: 1000, bill: 2, chargeId: CHARGE, removed: true }),
        line({ key: `charge:${REMOVAL}`, kind: 'removal', department: 'minibar', description: 'Two beers', amount: -1000, bill: 2, chargeId: REMOVAL, removesChargeId: CHARGE, reason: 'Entered twice' }),
        line({ key: 'charge:550e8400-e29b-41d4-a716-446655440002', kind: 'charge', department: 'laundry', description: 'Two shirts', amount: 900, chargeId: '550e8400-e29b-41d4-a716-446655440002' }),
      ],
      total: 15562,
      touristTax: 266,
      paid: 0,
      balance: 15562,
      invoices: [],
      cancelledInvoices: [],
      bills: [
        { bill: 1, total: 15562, paid: 0, balance: 15562, invoice: null, touristTax: 266, taxes: [{ vatRateBp: 1300, consumptionTaxRateBp: 0, gross: 14396, net: 12740, vat: 1656, consumptionTax: 0 }, { vatRateBp: 2500, consumptionTaxRateBp: 300, gross: 900, net: 703, vat: 176, consumptionTax: 21 }] },
        { bill: 2, total: 0, paid: 0, balance: 0, invoice: null, touristTax: 0, taxes: [] },
      ],
      byDepartment: [{ department: 'room', amount: 14396 }, { department: 'laundry', amount: 900 }, { department: 'tourist-tax', amount: 266 }],
      chargeableDepartments: ['minibar', 'laundry'],
    }
    const bill = guestBillViewOf(answer)

    expect(bill.charges).toBe(155.62)
    expect(bill.touristTax).toBe(2.66)
    expect(bill.lines.map((entry) => [entry.department, entry.description, entry.amount, entry.bill])).toEqual([
      ['Room', 'Room night, Standard Double', 143.96, 1],
      ['Tourist tax', 'Tourist tax, 2 people', 2.66, 1],
      ['Minibar', 'Two beers', 10, 2],
      ['Minibar', 'Taken off: Two beers (Entered twice)', -10, 2],
      ['Laundry', 'Two shirts', 9, 1],
    ])
    // Only a charge that is still on the bill can be taken off; what was taken off, and what took it off, are struck.
    expect(bill.lines.map((entry) => [entry.chargeId !== undefined, entry.struck, entry.movable])).toEqual([
      [false, false, true],
      [false, false, true],
      [false, true, true],
      [false, true, false],
      [true, false, true],
    ])
    // The line that took a charge off says which charge it goes with.
    expect(bill.lines[3]?.followsId).toBe(bill.lines[2]?.id)
    expect(bill.bills.map((part) => [part.label, part.charges])).toEqual([['Bill A', 155.62], ['Bill B', 0]])
    expect(bill.bills[0]?.taxes[1]).toEqual({ vatPct: 25, consumptionTaxPct: 3, gross: 9, net: 7.03, vat: 1.76, consumptionTax: 0.21 })
    expect(bill.byDepartment).toEqual([{ department: 'Room', amount: 143.96 }, { department: 'Laundry', amount: 9 }, { department: 'Tourist tax', amount: 2.66 }])
    // What is sent when a charge is added, and what is shown for it.
    expect(bill.chargeableDepartments).toEqual([{ value: 'minibar', label: 'Minibar' }, { value: 'laundry', label: 'Laundry' }])
    // Nothing is paid yet: all of it is the balance, and no bill has its invoice.
    expect([bill.paid, bill.balance, bill.payments]).toEqual([0, 155.62, []])
    expect(bill.bills.map((part) => [part.paid, part.balance, part.invoiced])).toEqual([[0, 155.62, false], [0, 0, false]])

    // Paid: the invoice is a receipt of the till, and the bill it paid is closed.
    const invoice = { id: 'inv-1', reservationId: reservation.id, bill: 1 as const, receiptId: 'rec-1', receiptNumber: '7/POSL3/1', issuedAt: '2026-12-13T09:05:00.000Z', total: 15562, currency: 'EUR', paymentMethod: 'card' as const, cancellation: null }
    const paid = guestBillViewOf({
      ...answer,
      reservation: { ...answer.reservation, status: 'checked-out', checkedOutAt: '2026-12-13T09:05:00.000Z' },
      paid: 15562,
      balance: 0,
      invoices: [invoice],
      bills: answer.bills.map((part) => (part.bill === 1 ? { ...part, paid: 15562, balance: 0, invoice } : part)),
    })
    expect([paid.paid, paid.balance]).toEqual([155.62, 0])
    expect(paid.payments).toEqual([{ id: 'inv-1', bill: 1, method: 'card', amount: 155.62, at: new Date('2026-12-13T09:05:00.000Z'), receiptId: 'rec-1', receiptNumber: '7/POSL3/1' }])
    expect(paid.bills.map((part) => [part.label, part.invoiced, part.balance])).toEqual([['Bill A', true, 0], ['Bill B', false, 0]])

    // Cancelled: the bill is open again, and the invoice stays in the list with what took it back.
    const cancelled = guestBillViewOf({
      ...answer,
      reservation: { ...answer.reservation, status: 'checked-out', checkedOutAt: '2026-12-13T09:05:00.000Z' },
      cancelledInvoices: [{ ...invoice, cancellation: { at: '2026-12-13T09:40:00.000Z', by: 'user-1', reason: 'Rung up as card, paid in cash', receiptId: 'rec-2', receiptNumber: '8/POSL3/1' } }],
    })
    expect([cancelled.paid, cancelled.balance, cancelled.bills[0]?.invoiced]).toEqual([0, 155.62, false])
    expect(cancelled.payments.map((payment) => [payment.receiptNumber, payment.cancelled])).toEqual([
      ['7/POSL3/1', { at: new Date('2026-12-13T09:40:00.000Z'), reason: 'Rung up as card, paid in cash', receiptId: 'rec-2', receiptNumber: '8/POSL3/1' }],
    ])
  })

  it('reads an invoice from the till\'s receipt: lines as issued, the tourist tax apart, who issued it, and the notice in the server\'s words', () => {
    const receipt = {
      id: 'rec-1',
      receiptNumber: '7/POSL3/1',
      issuedAt: '2026-12-13T09:05:00.000Z',
      operatorName: 'Marta',
      paymentMethod: 'cash' as const,
      currency: 'EUR',
      total: 12066,
      totalPassThrough: 266,
      lines: [
        { lineNumber: 1, articleName: 'Noćenje, Standard Double', articleGroupName: 'Smještaj', quantity: 1, unitPrice: 11800, lineTotal: 11800, passThrough: false },
        { lineNumber: 2, articleName: 'Turistička pristojba', articleGroupName: null, quantity: 2, unitPrice: 133, lineTotal: 266, passThrough: true },
      ],
      taxes: [{ vatRateBp: 1300, consumptionTaxRateBp: 0, gross: 11800, net: 10442, vat: 1358, consumptionTax: 0 }],
      fiscal: { status: 'fiscalized' as const, zki: 'abc', jir: null, notice: 'OVO NIJE FISKALIZIRANI RAČUN' },
      kind: 'sale' as const,
      cancels: null,
      cancellationReason: null,
      issuer: { name: 'Hoteli d.o.o.', oib: '18683136487', premises: { code: 'POSL3', name: 'Hotel Dunav', address: { street: 'Šetalište 4', postalCode: '31000', city: 'Osijek', country: 'HR' } } },
      buyer: null,
    }
    const invoice = stayInvoiceViewOf(receipt)
    expect(invoice).toEqual({
      receiptNumber: '7/POSL3/1',
      issuedAt: new Date('2026-12-13T09:05:00.000Z'),
      operatorName: 'Marta',
      method: 'cash',
      lines: [
        { id: 1, description: 'Noćenje, Standard Double', quantity: 1, unitPrice: 118, amount: 118, passThrough: false },
        { id: 2, description: 'Turistička pristojba', quantity: 2, unitPrice: 1.33, amount: 2.66, passThrough: true },
      ],
      total: 120.66,
      currency: 'EUR',
      // The base without tax is the server's own figure, not worked out here.
      taxes: [{ vatPct: 13, consumptionTaxPct: 0, gross: 118, net: 104.42, vat: 13.58, consumptionTax: 0 }],
      // The address in the lines a printed page gives it.
      issuer: { name: 'Hoteli d.o.o.', oib: '18683136487', premises: { code: 'POSL3', name: 'Hotel Dunav', address: ['Šetalište 4', '31000 Osijek', 'HR'] } },
      touristTax: 2.66,
      zki: 'abc',
      notice: 'OVO NIJE FISKALIZIRANI RAČUN',
    })

    // The receipt that takes an invoice back names it and says why; a sale names nothing.
    const cancellation = stayInvoiceViewOf({
      ...receipt,
      id: 'rec-2',
      receiptNumber: '8/POSL3/1',
      total: -12066,
      kind: 'cancellation',
      cancels: { id: 'rec-1', receiptNumber: '7/POSL3/1', issuedAt: '2026-12-13T09:05:00.000Z' },
      cancellationReason: 'Rung up as cash, paid by card',
    })
    expect(cancellation.cancels).toEqual({ receiptNumber: '7/POSL3/1', reason: 'Rung up as cash, paid by card' })
    expect(invoice).not.toHaveProperty('cancels')

    // An invoice in a company's name carries it as stored; a guest's own names nobody.
    const company = { name: 'Gradnja Osijek d.o.o.', address: 'Vukovarska 12, 31000 Osijek', oib: '12345678903' }
    expect(stayInvoiceViewOf({ ...receipt, buyer: company }).buyer).toEqual(company)
    expect(invoice).not.toHaveProperty('buyer')
  })

  it('reads the housekeeping board: a room to clean, who has it, and nothing that was not said', () => {
    const board = housekeepingBoardViewOf({
      today: '2026-12-14',
      tasks: [
        {
          id: 'task-1', roomId: 'room-1', roomNumber: '101', floor: 1, roomTypeName: 'Standard Double', roomStatus: 'dirty', kind: 'checkout', status: 'pending', priority: true,
          reservationId: 'res-1', assigneeStaffMemberId: null, assigneeName: null, startedAt: null, completedAt: null, completedBy: null, issue: null, inspectedAt: null, inspectedBy: null,
        },
        {
          id: 'task-2', roomId: 'room-2', roomNumber: '102', floor: 1, roomTypeName: 'Standard Double', roomStatus: 'clean', kind: 'checkout', status: 'done', priority: false,
          reservationId: null, assigneeStaffMemberId: 'staff-1', assigneeName: 'Mira', startedAt: '2026-12-14T08:00:00.000Z', completedAt: '2026-12-14T08:40:00.000Z', completedBy: 'user-1', issue: 'A lamp does not work', inspectedAt: null, inspectedBy: null,
        },
      ],
      staff: [{ id: 'staff-1', name: 'Mira', open: 0, finished: 1 }],
    })
    expect(board.date).toEqual(new Date(2026, 11, 14))
    // Nobody has it and nothing has happened: those fields are absent, not empty.
    expect(board.tasks[0]).toEqual({ id: 'task-1', roomId: 'room-1', roomNumber: '101', floor: 1, roomTypeName: 'Standard Double', roomStatus: 'dirty', type: 'checkout', status: 'pending', priority: true })
    expect(board.tasks[1]).toMatchObject({ status: 'done', assigneeId: 'staff-1', assigneeName: 'Mira', completedAt: new Date('2026-12-14T08:40:00.000Z'), issue: 'A lamp does not work' })
    expect(board.staff).toEqual([{ id: 'staff-1', name: 'Mira', open: 0, finished: 1 }])
  })

  it('takes no payment until someone has said who takes it', async () => {
    forgetDeskOperators()
    let asked = false
    await expect(
      asDeskOperator('unit-1', async () => {
        asked = true
        return null
      }),
    ).rejects.toThrow('Say who takes the payment first')
    // The server was not asked: there is no session to send.
    expect(asked).toBe(false)
  })

  it('offers room types in whole currency units and rate plans in percent', () => {
    const options = bookingOptionsViewOf({
      roomTypes: [{ id: 'double', name: 'Standard Double', capacity: 2, rate: { amount: 11800, currency: 'EUR' } }],
      ratePlans: [
        { id: 'flex', name: 'Flexible rate', includes: null, adjustmentBp: 0 },
        { id: 'nr', name: 'Non-refundable', includes: 'Breakfast', adjustmentBp: -1200 },
      ],
      channels: ['Walk-in'],
    })
    expect(options.roomTypes).toEqual([{ id: 'double', name: 'Standard Double', capacity: 2, rate: 118 }])
    expect(options.ratePlans).toEqual([
      { id: 'flex', name: 'Flexible rate', includes: '', adjustPct: 0 },
      { id: 'nr', name: 'Non-refundable', includes: 'Breakfast', adjustPct: -12 },
    ])
  })

  it('works out the price of a night the way the server does', () => {
    // The server's own examples (packages/accommodation, rate-plan.test.ts).
    expect(nightlyRateOf(118, 22)).toBe(143.96)
    expect(nightlyRateOf(164, -12)).toBe(144.32)
    expect(nightlyRateOf(99.99, 15)).toBe(114.99)
    expect(nightlyRateOf(0.05, -10)).toBe(0.05)
    expect(nightlyRateOf(118, 0)).toBe(118)
  })
})

describe('a write the server refused', () => {
  it('becomes a sentence for the person, by the server\'s code', async () => {
    const refuse = (code: string, payload: unknown) => () => Promise.reject(new ApiError(409, code, payload))
    const sentences = { NoRoomFree: 'No room is free.', TooManyGuests: (answer: Record<string, unknown>) => `It sleeps ${String(answer.capacity)}.` }

    await expect(withSentences(refuse('NoRoomFree', {}), sentences)).rejects.toMatchObject({ name: 'ActionError', message: 'No room is free.' })
    await expect(withSentences(refuse('TooManyGuests', { capacity: 2 }), sentences)).rejects.toMatchObject({ message: 'It sleeps 2.' })
    // A refusal because of the user's role has a sentence whatever the request.
    await expect(withSentences(() => Promise.reject(new ApiError(403, 'not_permitted', { permission: 'reception.write' })), sentences)).rejects.toMatchObject({ name: 'ActionError', message: 'Your role does not include this. Nothing was changed.' })
    // A refusal nobody wrote a sentence for is passed on as it is, and so is anything that is no refusal.
    await expect(withSentences(refuse('SomethingElse', {}), sentences)).rejects.toBeInstanceOf(ApiError)
    await expect(withSentences(refuse('toString', {}), sentences)).rejects.toBeInstanceOf(ApiError)
    await expect(withSentences(() => Promise.reject(new TypeError('Failed to fetch')), sentences)).rejects.toBeInstanceOf(TypeError)
    await expect(withSentences(() => Promise.resolve(7), sentences)).resolves.toBe(7)
  })
})

describe('the hotel\'s day, as Today reads it', () => {
  const answer = {
    today: '2026-12-16',
    tonight: { roomsSold: 12, available: 24, roomRevenue: { amount: 120000, currency: 'EUR' } },
    lastNight: { roomsSold: 0, available: 24, roomRevenue: null },
    arrivals: { arrived: 2, expected: 3 },
    departures: { departed: 1, due: 4 },
    inHouse: { guests: 20, rooms: 11 },
    roomsByStatus: [{ status: 'occupied' as const, count: 11 }],
    housekeeping: { pending: 1, inProgress: 0, done: 2, inspected: 1, total: 4, priority: 1 },
  }

  it('works occupancy, ADR and RevPAR out of the server\'s totals, in whole euros', () => {
    const view = hotelTodayViewOf(answer, new Date())
    expect(view.tonight).toEqual({ roomsSold: 12, available: 24, occupancy: 0.5, roomRevenue: 1200, adr: 100, revpar: 50 })
    expect([view.date.getFullYear(), view.date.getMonth(), view.date.getDate()]).toEqual([2026, 11, 16])
  })

  it('has no ADR without a room sold, and no revenue figures without revenue', () => {
    const view = hotelTodayViewOf({ ...answer, tonight: { roomsSold: 0, available: 24, roomRevenue: { amount: 0, currency: 'EUR' } } }, new Date())
    expect(view.tonight).toMatchObject({ occupancy: 0, adr: null, revpar: 0 })
    expect(view.lastNight).toMatchObject({ occupancy: 0, roomRevenue: null, adr: null, revpar: null })
  })
})

describe('the hotel\'s revenue, as Revenue reads it', () => {
  const eur = (amount: number) => ({ amount, currency: 'EUR' })
  const answer = {
    period: { from: '2026-11-18', to: '2026-12-15', previousFrom: '2026-10-21', previousTo: '2026-11-17' },
    current: { roomsSold: 300, available: 672, roomRevenue: eur(4_500_000) },
    previous: { roomsSold: 0, available: 672, roomRevenue: null },
    nights: [{ date: '2026-12-15', roomsSold: 0, available: 24, roomRevenue: null }],
    pace: [{ weekStart: '2026-12-14', onBooks: 84, capacity: 168, pickup: 12, roomRevenue: eur(1_260_000) }],
    channels: [
      { channel: 'Direct website', due: 10, lost: 2, stays: 8, roomNights: 20, roomRevenue: eur(300_000) },
      { channel: 'Online travel agency', due: 4, lost: 0, stays: 4, roomNights: 10, roomRevenue: eur(100_000) },
    ],
    ratePlans: [
      { id: 'p1', name: 'Flexible', includes: null, adjustmentBp: 0, isActive: true, roomNights: 30, roomRevenue: eur(450_000) },
      { id: 'p2', name: 'Non-refundable', includes: 'Breakfast', adjustmentBp: -1000, isActive: true, roomNights: 0, roomRevenue: null },
    ],
  }
  const view = hotelRevenueViewOf(answer, 28, new Date())

  it('works occupancy, ADR and RevPAR of the period out of the server\'s totals, in whole euros', () => {
    expect(view.current).toEqual({ roomsSold: 300, available: 672, roomRevenue: 45000, occupancy: 300 / 672, adr: 150, revpar: 45000 / 672 })
    // Nothing sold before is no revenue, not an unknown one.
    expect(view.previous).toMatchObject({ occupancy: 0, roomRevenue: 0, adr: null, revpar: 0 })
    expect(view.pace[0]).toMatchObject({ occupancy: 0.5, pickup: 12, revenue: 12600 })
  })

  it('gives each channel its share of revenue and of what was lost, and each plan its share of nights', () => {
    expect(view.channels.map((row) => [row.channel, row.share, row.lost, row.adr])).toEqual([
      ['Direct website', 0.75, 0.2, 150],
      ['Online travel agency', 0.25, 0, 100],
    ])
    expect(view.ratePlans.map((plan) => [plan.name, plan.adjustPct, plan.share, plan.adr, plan.includes])).toEqual([
      ['Flexible', 0, 1, 150, ''],
      ['Non-refundable', -10, 0, null, 'Breakfast'],
    ])
  })
})

describe('sales over a period, as Analytics reads them', () => {
  const hour = (businessDate: string, at: number, sales: number, transactions: number, items: number) => ({ businessDate, hour: at, currency: 'EUR', sales, transactions, items })
  // Wednesday 16 December is trading: the last 7 completed days are 9 to 15 December, the 7 before 2 to 8.
  const ANSWER: SalesResponse = {
    from: '2026-12-02',
    to: '2026-12-15',
    dayStartHour: 6,
    days: [
      { businessDate: '2026-12-08', currency: 'EUR', sales: 8000, transactions: 30, items: 45 },
      { businessDate: '2026-12-09', currency: 'EUR', sales: 5000, transactions: 20, items: 30 },
      // A second currency is never added to the first.
      { businessDate: '2026-12-12', currency: 'USD', sales: 999, transactions: 1, items: 1 },
      { businessDate: '2026-12-15', currency: 'EUR', sales: 10000, transactions: 40, items: 60 },
    ],
    hours: [
      hour('2026-12-08', 10, 8000, 30, 45),
      // Two at night belongs to no part of a cafe's day.
      hour('2026-12-09', 2, 5000, 20, 30),
      hour('2026-12-15', 9, 4000, 15, 20),
      hour('2026-12-15', 20, 6000, 25, 40),
    ],
  }
  const AS_OF = new Date('2026-12-16T10:00:00.000Z')

  it('adds the period up against the one before, and gives every day of it with the same weekday a period earlier', () => {
    const view = salesOverviewOf(ANSWER, '2026-12-16', 7, AS_OF)
    expect(view?.period).toEqual({ days: 7, from: new Date(2026, 11, 9), to: new Date(2026, 11, 15), previousFrom: new Date(2026, 11, 2), previousTo: new Date(2026, 11, 8) })
    expect(view?.current).toEqual({ revenue: 150, transactions: 60, items: 90, covers: 0, cost: 0, target: 0 })
    expect(view?.previous).toEqual({ revenue: 80, transactions: 30, items: 45, covers: 0, cost: 0, target: 0 })
    expect(view?.days).toHaveLength(7)
    expect(view?.days[0]).toEqual({ date: new Date(2026, 11, 9), revenue: 50, transactions: 20, previousRevenue: 0, target: 0 })
    expect(view?.days[6]).toEqual({ date: new Date(2026, 11, 15), revenue: 100, transactions: 40, previousRevenue: 80, target: 0 })
    expect(view?.import?.source).toBe('AIDEA Till')
  })

  it('is nothing for a venue that sold nothing in either period', () => {
    expect(salesOverviewOf({ ...ANSWER, days: [], hours: [] }, '2026-12-16', 7, AS_OF)).toBeNull()
  })

  it('breaks the period down by part of the day, leaving out hours in no part and parts with no sales', () => {
    const parts = [
      { id: 'morning', label: 'Morning', fromHour: 6, toHour: 11 },
      { id: 'midday', label: 'Midday', fromHour: 11, toHour: 15 },
      { id: 'evening', label: 'Evening', fromHour: 19, toHour: 24 },
    ]
    expect(servicePeriodBreakdownOf(ANSWER, '2026-12-16', 7, parts)).toEqual([
      { id: 'morning', label: 'Morning', revenue: 40, qty: 20, share: 0.4, previousRevenue: 80 },
      { id: 'evening', label: 'Evening', revenue: 60, qty: 40, share: 0.6, previousRevenue: 0 },
    ])
  })

  it('breaks the period down by article group, largest first', () => {
    const product = (category: string, revenue: number, qty: number, previousRevenue: number) => ({ id: `${category}-${revenue}`, name: category, category, price: 1, qty, revenue, previousQty: 0, previousRevenue })
    const rows = categoryBreakdownOf([product('Kava', 169.2, 120, 126.9), product('Pivo', 920, 310, 0), product('Kava', 10, 5, 0)])
    expect(rows.map((row) => [row.label, row.revenue, row.qty, row.previousRevenue])).toEqual([
      ['Pivo', 920, 310, 0],
      ['Kava', 179.2, 125, 126.9],
    ])
    expect(rows[0]?.share).toBeCloseTo(920 / 1099.2)
    // Nothing sold in either period: an empty breakdown, not rows of zeros.
    expect(categoryBreakdownOf([product('Kava', 0, 0, 0)])).toEqual([])
  })

  it('averages sales by weekday and hour, the hours in the order of the business day', () => {
    const view = salesHeatmapOf(
      {
        from: '2026-11-18',
        to: '2026-12-15',
        dayStartHour: 6,
        days: [],
        hours: [hour('2026-12-07', 9, 1000, 4, 4), hour('2026-12-14', 9, 2000, 8, 8), hour('2026-12-12', 23, 9000, 30, 30), hour('2026-12-13', 1, 400, 2, 2)],
      },
      4,
    )
    expect(view.hours).toEqual([9, 23, 1])
    expect(view.weekdays[0]).toEqual({ label: 'Monday', values: [7.5, 0, 0] })
    expect(view.weekdays[5]).toEqual({ label: 'Saturday', values: [0, 22.5, 0] })
    expect(view.weekdays[6]).toEqual({ label: 'Sunday', values: [0, 0, 1] })
    expect(view.peak).toEqual({ weekday: 'Saturday', hour: 23, revenue: 22.5 })
    expect(view.weeks).toBe(4)
  })
})

describe("a restaurant's day, as Today's service reads it", () => {
  const tab = (openedAt: string, pieces: number, amount: number) => ({ id: `tab-${openedAt}`, openedAt, pieces, totals: [{ currency: 'EUR', amount }] })

  it('draws a placed area as placed, each table free or occupied with its bill', () => {
    const view = floorPlanViewOf({
      areas: [
        {
          id: 'sala',
          name: 'Sala',
          tables: [
            { id: 't1', label: '1', seats: 2, shape: 'round', position: { x: 14, y: 20 }, openTab: null },
            { id: 't3', label: '3', seats: 4, shape: 'square', position: { x: 40, y: 20 }, openTab: tab('2026-12-16T12:40:00.000Z', 4, 4400) },
          ],
        },
        { id: 'terasa', name: 'Terasa', tables: [{ id: 'tt2', label: 'T2', seats: 4, shape: 'round', position: { x: 72, y: 30 }, openTab: tab('2026-12-16T11:55:00.000Z', 4, 1510) }] },
      ],
    })
    expect(view.areas).toEqual([
      { id: 'sala', name: 'Sala' },
      { id: 'terasa', name: 'Terasa' },
    ])
    expect(view.tables).toEqual([
      { id: 't1', areaId: 'sala', label: '1', seats: 2, shape: 'round', x: 14, y: 20, status: 'free' },
      { id: 't3', areaId: 'sala', label: '3', seats: 4, shape: 'square', x: 40, y: 20, status: 'occupied', bill: { openedAt: new Date('2026-12-16T12:40:00.000Z'), pieces: 4, total: 44 } },
      { id: 'tt2', areaId: 'terasa', label: 'T2', seats: 4, shape: 'round', x: 72, y: 30, status: 'occupied', bill: { openedAt: new Date('2026-12-16T11:55:00.000Z'), pieces: 4, total: 15.1 } },
    ])
    expect([view.free, view.open, view.onBills]).toEqual([1, 2, 59.1])
    expect(view.longestOpen).toEqual({ label: 'T2', openedAt: new Date('2026-12-16T11:55:00.000Z') })
  })

  it('lays an area with a table nobody placed out in rows, whole, and leaves a placed area alone', () => {
    const free = (id: string, position: { x: number; y: number } | null) => ({ id, label: id, seats: 2, shape: 'square' as const, position, openTab: null })
    const view = floorPlanViewOf({
      areas: [
        { id: 'mixed', name: 'Mixed', tables: [free('a', { x: 5, y: 5 }), free('b', null), free('c', { x: 5, y: 5 })] },
        { id: 'placed', name: 'Placed', tables: [free('d', { x: 90, y: 90 })] },
      ],
    })
    expect(view.tables.map((table) => [table.id, table.x, table.y])).toEqual([
      ['a', 17, 50],
      ['b', 50, 50],
      ['c', 83, 50],
      ['d', 90, 90],
    ])
    expect(view.longestOpen).toBeNull()

    // Up to four in one row, then rows of five, then of six; nothing on top of anything.
    expect(rowsLayout(1)).toEqual([{ x: 50, y: 50 }])
    expect(rowsLayout(7).map((place) => place.y)).toEqual([25, 25, 25, 25, 25, 75, 75])
    const twelve = rowsLayout(12)
    expect(new Set(twelve.map((place) => `${place.x} ${place.y}`)).size).toBe(12)
    expect(twelve[11]).toEqual({ x: 92, y: 75 })
  })

  it('lists what is on a table\'s bill, and nothing for a free table', () => {
    expect(tableBillViewOf({ tab: null })).toBeNull()
    const bill = tableBillViewOf({
      tab: {
        ...tab('2026-12-16T12:40:00.000Z', 4, 4400),
        items: [
          { articleId: 'fis', articleName: 'Fiš paprikaš', quantity: 2, currency: 'EUR', unitPrice: 1600, lineTotal: 3200, onSale: true },
          { articleId: 'vino', articleName: 'Graševina 0,2', quantity: 2, currency: 'EUR', unitPrice: 600, lineTotal: 1200, onSale: false },
        ],
      },
    })
    expect(bill).toEqual({
      openedAt: new Date('2026-12-16T12:40:00.000Z'),
      pieces: 4,
      total: 44,
      items: [
        { articleId: 'fis', name: 'Fiš paprikaš', quantity: 2, lineTotal: 32, onSale: true },
        { articleId: 'vino', name: 'Graševina 0,2', quantity: 2, lineTotal: 12, onSale: false },
      ],
    })
  })

  it('adds the hours of each service period up, and says which has started', () => {
    const hour = (at: number, revenue: number, comparable: number) => ({ hour: at, revenue, transactions: 1, comparable, imported: true })
    const view = tradingDayViewOf({
      businessDate: '2026-12-16',
      comparableDate: '2026-12-09',
      asOf: '2026-12-16T12:30:00.000Z',
      currencies: [],
    })
    const day = { ...view, hours: [hour(8, 20, 15), hour(12, 120.5, 100), hour(13, 80, 140), hour(19, 0, 300)] }
    const periods = [
      { id: 'breakfast', label: 'Breakfast', fromHour: 6, toHour: 11 },
      { id: 'lunch', label: 'Lunch', fromHour: 11, toHour: 17 },
      { id: 'dinner', label: 'Dinner', fromHour: 17, toHour: 24 },
    ]
    expect(servicePeriodsOfDay(day, periods, 13)).toEqual([
      { id: 'breakfast', name: 'Breakfast', fromHour: 6, toHour: 11, state: 'finished', revenue: 20, comparable: 15 },
      { id: 'lunch', name: 'Lunch', fromHour: 11, toHour: 17, state: 'running', revenue: 200.5, comparable: 240 },
      { id: 'dinner', name: 'Dinner', fromHour: 17, toHour: 24, state: 'upcoming', revenue: 0, comparable: 300 },
    ])
  })
})

describe('a task as the Tasks screen reads it', () => {
  const NOW = new Date('2026-12-18T10:00:00Z')
  const task = (change: Partial<TaskResponse> = {}): TaskResponse => ({
    id: 'task-1',
    businessUnitId: 'hotel',
    title: 'Extra towels',
    detail: '2',
    department: 'housekeeping',
    priority: 'normal',
    source: 'guest-request',
    templateId: 'template-1',
    status: 'open',
    dueAt: '2026-12-18T09:45:00.000Z',
    assigneeStaffMemberId: 'staff-1',
    assigneeName: 'Jasna',
    startedAt: null,
    completedAt: null,
    completedBy: null,
    cancelledAt: null,
    cancelledBy: null,
    cancellationReason: null,
    links: [
      { module: 'accommodation', kind: 'reservation', id: 'res-1', label: 'R-00042' },
      { module: 'accommodation', kind: 'room', id: 'room-1', label: '204' },
    ],
    history: [{ status: 'open', at: '2026-12-18T09:30:00.000Z', by: 'user-1' }],
    createdBy: 'user-1',
    createdAt: '2026-12-18T09:30:00.000Z',
    updatedAt: '2026-12-18T09:30:00.000Z',
    ...change,
  })

  it('names the department, the room and the stay, and says whose it is and whether it is late', () => {
    const view = taskViewOf(task(), NOW, 'staff-1')
    expect(view).toMatchObject({
      title: 'Extra towels',
      detail: '2',
      department: 'Housekeeping',
      assigneeName: 'Jasna',
      mine: true,
      overdue: true,
      room: { id: 'room-1', number: '204' },
      stay: { id: 'res-1', code: 'R-00042' },
    })
    expect(taskViewOf(task(), NOW, 'staff-2').mine).toBe(false)
    expect(taskViewOf(task(), NOW, null).mine).toBe(false)
  })

  it('is not late once it is done or cancelled, and has no room or stay when the server sends none', () => {
    expect(taskViewOf(task({ status: 'done', completedAt: '2026-12-18T09:50:00.000Z' }), NOW, null).overdue).toBe(false)
    expect(taskViewOf(task({ status: 'cancelled', cancelledAt: '2026-12-18T09:50:00.000Z', cancellationReason: 'Wrong room' }), NOW, null)).toMatchObject({
      overdue: false,
      cancellationReason: 'Wrong room',
    })
    // What a person doing the work is sent: the room, never the stay.
    const forWorker = taskViewOf(task({ links: [{ module: 'accommodation', kind: 'room', id: 'room-1', label: '204' }], assigneeStaffMemberId: null, assigneeName: null, detail: null }), NOW, 'staff-1')
    expect(forWorker.stay).toBeUndefined()
    expect(forWorker.assigneeName).toBeUndefined()
    expect(forWorker.detail).toBeUndefined()
    expect(forWorker.mine).toBe(false)
  })

  it('offers of an application\'s departments those a task can go to', () => {
    expect(taskDepartmentsOf(['Management', 'Front office', 'Housekeeping', 'Maintenance', 'Sales', 'Finance', 'Security'])).toHaveLength(7)
    expect(taskDepartmentsOf(['Housekeeping', 'Gardening'])).toEqual(['Housekeeping'])
  })
})

describe('handover notes as the Handover tab reads them', () => {
  const SEED = '00000000-0000-0000-0000-000000000001'
  const note = (change: Partial<HandoverNoteResponse> = {}): HandoverNoteResponse => ({
    id: 'note-1',
    businessUnitId: 'hotel',
    department: 'front-office',
    shift: 'Evening',
    text: 'The taxi for 305 is confirmed.',
    writtenAt: '2026-12-18T05:40:00.000Z',
    writtenBy: 'user-marta',
    writtenByName: 'Marta',
    acknowledgedAt: null,
    acknowledgedBy: null,
    acknowledgedByName: null,
    ...change,
  })

  it('name the department as the screens do, and who wrote and read each', () => {
    const view = handoverListViewOf({
      departments: 'all',
      notes: [
        note({ acknowledgedAt: '2026-12-18T06:10:00.000Z', acknowledgedBy: 'user-ana', acknowledgedByName: 'Ana' }),
        note({ id: 'note-2', department: 'housekeeping', writtenBy: SEED, writtenByName: null }),
        note({ id: 'note-3', writtenBy: 'user-new', writtenByName: null, acknowledgedAt: '2026-12-18T06:10:00.000Z', acknowledgedBy: SEED, acknowledgedByName: null }),
      ],
    })
    expect(view.writesFor).toBe('all')
    expect(view.notes[0]).toMatchObject({ department: 'Front office', shift: 'Evening', by: 'Marta', acknowledgedBy: 'Ana', at: new Date('2026-12-18T05:40:00.000Z') })
    // The seed writes as the system; a user nobody named yet is still a colleague.
    expect(view.notes[1]).toMatchObject({ department: 'Housekeeping', by: 'Sample data' })
    expect(view.notes[1]?.acknowledgedBy).toBeUndefined()
    expect(view.notes[2]).toMatchObject({ by: 'A colleague', acknowledgedBy: 'Sample data' })
  })

  it('say which departments the reader may write for, and count a department\'s unread notes', () => {
    const view = handoverListViewOf({
      departments: ['front-office'],
      notes: [note(), note({ id: 'note-2', acknowledgedAt: '2026-12-18T06:10:00.000Z', acknowledgedBy: 'user-ana', acknowledgedByName: 'Ana' }), note({ id: 'note-3', department: 'housekeeping' })],
    })
    expect(view.writesFor).toEqual(['Front office'])
    expect(unreadHandoversOf(view, 'front-office').map((entry) => entry.id)).toEqual(['note-1'])
    expect(unreadHandoversOf(view, 'housekeeping').map((entry) => entry.id)).toEqual(['note-3'])
    expect(unreadHandoversOf(view, 'maintenance')).toEqual([])
  })
})

describe('a request type as the screens read it', () => {
  it('names its department as the screens do and says whether it is on offer', () => {
    const template = { id: 'type-1', title: 'Hair dryer', department: 'housekeeping', priority: 'normal' as const, dueInMinutes: 20, sortOrder: 11, isActive: true, deactivatedAt: null }
    expect(requestTypeViewOf(template)).toEqual({ id: 'type-1', title: 'Hair dryer', department: 'Housekeeping', priority: 'normal', dueInMinutes: 20, active: true })
    expect(requestTypeViewOf({ ...template, department: 'front-office', isActive: false, deactivatedAt: '2026-12-21T10:00:00.000Z' })).toMatchObject({ department: 'Front office', active: false })
  })

  it('says how long it may take in minutes, hours and days', () => {
    expect([10, 45, 60, 90, 120, 480, 1440, 2880, 10080].map(dueWithinLabel)).toEqual(['10 min', '45 min', '1 h', '1 h 30 min', '2 h', '8 h', '1 day', '2 days', '7 days'])
  })
})

describe("a hotel's setup, as whoever runs it reads it", () => {
  const type = (id: string, name: string, sortOrder: number, amount: number, isActive = true) => ({ id, name, capacity: 2, rate: { amount, currency: 'EUR' }, sortOrder, isActive })
  const room = (id: string, number: string, roomTypeId: string, isActive = true) => ({ id, roomTypeId, number, floor: 1, isActive })

  it('lists the room types in the booking form\'s order with their rooms counted, the rooms by number, and the plans as percentages', () => {
    const setup = hotelSetupViewOf(
      [type('suite', 'Suite', 2, 28900), type('double', 'Standard Double', 0, 11850), type('old', 'Annex', 1, 9000, false)],
      [room('r10', '10', 'double'), room('r9', '9', 'double'), room('r101a', '101A', 'suite'), room('r101', '101', 'suite', false)],
      [
        { id: 'hb', name: 'Half board', includes: 'Breakfast and dinner', adjustmentBp: 2200, sortOrder: 1, isActive: true },
        { id: 'flex', name: 'Flexible rate', includes: null, adjustmentBp: 0, sortOrder: 0, isActive: true },
        { id: 'nr', name: 'Non-refundable', includes: null, adjustmentBp: -1250, sortOrder: 2, isActive: false },
      ],
    )
    expect(setup.roomTypes.map((entry) => [entry.name, entry.rate, entry.active, entry.rooms, entry.roomsOff])).toEqual([
      ['Standard Double', 118.5, true, 2, 0],
      ['Annex', 90, false, 0, 0],
      ['Suite', 289, true, 1, 1],
    ])
    expect(setup.rooms.map((entry) => `${entry.number} ${entry.typeName}${entry.active ? '' : ' (off)'}`)).toEqual(['9 Standard Double', '10 Standard Double', '101 Suite (off)', '101A Suite'])
    expect(setup.ratePlans.map((entry) => [entry.name, entry.includes, entry.adjustPct, entry.active])).toEqual([
      ['Flexible rate', '', 0, true],
      ['Half board', 'Breakfast and dinner', 22, true],
      ['Non-refundable', '', -12.5, false],
    ])
    expect(setup.currency).toBe('EUR')
    // A new type and a new plan go after the last one, whatever the server would do with no place given.
    expect(setup.nextOrder).toEqual({ roomType: 3, ratePlan: 3 })
  })

  it('prices a hotel that has priced nothing yet in euros, and puts its first type and plan first', () => {
    const setup = hotelSetupViewOf([], [], [])
    expect(setup.currency).toBe('EUR')
    expect(setup.nextOrder).toEqual({ roomType: 0, ratePlan: 0 })
  })

  it('sends a typed price as whole cents and a typed percentage as whole basis points', () => {
    // 118.5 * 100 and 1.15 * 100 are not whole numbers in binary; both must come out whole.
    expect([118, 118.5, 1.15, 0, 289.99].map(minorUnitsOf)).toEqual([11800, 11850, 115, 0, 28999])
    expect([22, -12.5, 0, 0.07].map(basisPointsOf)).toEqual([2200, -1250, 0, 7])
  })

  it('words a plan\'s change of the price and a tax class\'s rates', () => {
    expect([22, -12, -12.5, 0].map(adjustmentLabel)).toEqual(['+22%', '−12%', '−12.5%', 'Same price'])
    expect(taxRatesLabel(1300, 0)).toBe('13% VAT')
    expect(taxRatesLabel(2500, 300)).toBe('25% VAT + 3% consumption tax')
    expect(taxRatesLabel(500, 0)).toBe('5% VAT')
  })

  it('reads the bill settings with every department said, and what they are chosen from', () => {
    const taxClass = (id: string, name: string, vatRateBp: number, isActive = true) => ({ id, legalEntityId: 'le', name, vatRateBp, consumptionTaxRateBp: 0, isActive })
    const account = (id: string, code: string, name: string) => ({ id, legalEntityId: 'le', code, name, accountType: 'liability' as const, isPostable: true, isActive: true })
    const setup = billSetupViewOf(
      { roomTaxClassId: 'tc-13', departmentTaxClasses: { minibar: 'tc-25', laundry: null }, touristTaxAccountId: 'a-2430', touristTax: { summer: 165, winter: 110, currency: 'EUR' } },
      [taxClass('tc-25', 'Usluge 25%', 2500), taxClass('tc-13', 'Smještaj 13%', 1300), taxClass('tc-old', 'Stara', 1000, false)],
      [account('a-2500', '2500', 'Ostale obveze'), account('a-2430', '2430', 'Boravišna pristojba')],
    )
    expect(setup.settings).toEqual({
      roomTaxClassId: 'tc-13',
      departmentTaxClasses: { minibar: 'tc-25', restaurant: null, bar: null, laundry: null, other: null },
      touristTaxSummer: 1.65,
      touristTaxWinter: 1.1,
      touristTaxAccountId: 'a-2430',
    })
    expect(setup.currency).toBe('EUR')
    expect(setup.departments.map((entry) => entry.label)).toEqual(['Minibar', 'Restaurant', 'Bar', 'Laundry', 'Other'])
    expect(setup.taxClasses.map((entry) => `${entry.name}: ${entry.rates}${entry.active ? '' : ' (off)'}`)).toEqual(['Smještaj 13%: 13% VAT', 'Stara: 10% VAT (off)', 'Usluge 25%: 25% VAT'])
    expect(setup.accounts.map((entry) => entry.label)).toEqual(['2430 · Boravišna pristojba', '2500 · Ostale obveze'])
  })

  it('has no settings and no currency for a hotel that has not set its bill up', () => {
    const setup = billSetupViewOf(null, [], [])
    expect(setup.settings).toBeNull()
    expect(setup.currency).toBeNull()
    expect(setup.departments).toHaveLength(5)
  })
})

describe('lost and found', () => {
  it('reads an item with the stay that last left its room, and leaves out what is not there', () => {
    const kept = {
      id: 'item-1', description: 'Phone charger', roomId: 'room-1', roomNumber: '101', storage: 'Reception', status: 'stored' as const, foundAt: '2026-12-23T10:00:00.000Z',
      foundBy: 'user-1', foundByName: 'Jasna', lastStay: { reservationId: 'res-1', code: 'R-00369', checkedOutAt: '2026-12-23T08:00:00.000Z' }, closing: null,
    }
    expect(foundItemViewOf(kept)).toEqual({
      id: 'item-1', description: 'Phone charger', foundAt: new Date('2026-12-23T10:00:00.000Z'), roomNumber: '101', finder: 'Jasna', storage: 'Reception', status: 'stored',
      lastStay: { reservationId: 'res-1', code: 'R-00369', checkedOutAt: new Date('2026-12-23T08:00:00.000Z') },
    })
    // A public area, found by the seed, ended by someone nobody has named.
    const ended = foundItemViewOf({ ...kept, roomId: null, roomNumber: null, lastStay: null, foundBy: '00000000-0000-0000-0000-000000000001', foundByName: null, status: 'handed-over', closing: { at: '2026-12-24T10:00:00.000Z', by: 'user-2', byName: null, note: 'First station' } })
    expect(ended).toMatchObject({ finder: 'Sample data', status: 'handed-over', closed: { at: new Date('2026-12-24T10:00:00.000Z'), by: 'A colleague', note: 'First station' } })
    expect(ended).not.toHaveProperty('roomNumber')
    expect(ended).not.toHaveProperty('lastStay')
  })
})
