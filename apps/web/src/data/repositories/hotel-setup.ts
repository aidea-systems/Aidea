import { format, parse } from 'date-fns'

import { ApiError, apiGet, apiPatch, apiPost, apiPut } from '../api/http'
import type {
  BillSettingsResponse,
  ChargeDepartmentResponse,
  LedgerAccountResponse,
  LedgerAccountsResponse,
  RatePlanResponse,
  RatePlansResponse,
  RoomResponse,
  RoomsResponse,
  RoomTypeResponse,
  RoomTypesResponse,
  TaxClassResponse,
  TaxClassesResponse,
} from '../api/types'

import { withSentences } from './errors'
import { billDepartmentLabel } from './hotel'

/**
 * What a hotel lets and what its bills are worked out from, as whoever runs
 * it sets them up: room types with their prices, rooms, rate plans, and the
 * bill settings. Read from and written to the accommodation module's setup
 * routes, which ask for the permission to set a hotel up; the bill settings
 * also read the company's tax classes and ledger accounts, which only an
 * owner may.
 *
 * The original frontend has none of this: its rooms and prices are generated.
 *
 * Amounts are in whole currency units for the screens (118 is 118,00) and go
 * back as whole minor units; a rate plan's change of the price is a percentage
 * here and whole basis points on the wire. Both are converted once, in this
 * file. Nothing is deleted: a room type, a room and a rate plan are switched
 * off and back on.
 */

const accommodation = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}/accommodation`
/** The currency of a hotel that has priced nothing yet. */
const DEFAULT_CURRENCY = 'EUR'
/** The API's largest page. */
const PAGE = 200

/** 118.5 as 11850 minor units. Rounded, because 118.5 * 100 is not always a whole number in binary. */
export const minorUnitsOf = (amount: number): number => Math.round(amount * 100)
/** 12.5 % as 1250 basis points. */
export const basisPointsOf = (percent: number): number => Math.round(percent * 100)
/** "+22%", "−12%", or "Same price" for a plan that changes nothing. Up to two decimals. */
export function adjustmentLabel(adjustPct: number): string {
  if (adjustPct === 0) return 'Same price'
  return `${adjustPct > 0 ? '+' : '−'}${Number(Math.abs(adjustPct).toFixed(2))}%`
}
/** "13% VAT", or "25% VAT + 3% consumption tax". */
export function taxRatesLabel(vatRateBp: number, consumptionTaxRateBp: number): string {
  const percent = (basisPoints: number) => `${Number((basisPoints / 100).toFixed(2))}%`
  return consumptionTaxRateBp === 0 ? `${percent(vatRateBp)} VAT` : `${percent(vatRateBp)} VAT + ${percent(consumptionTaxRateBp)} consumption tax`
}

/** Every page of one of the API's lists. The setup lists are short and a screen shows them whole. */
async function everyPage<Answer extends { nextCursor: string | null }, Row>(path: string, rowsOf: (answer: Answer) => Row[]): Promise<Row[]> {
  const rows: Row[] = []
  let cursor: string | null = null
  do {
    const answer: Answer = await apiGet<Answer>(`${path}${path.includes('?') ? '&' : '?'}limit=${PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    rows.push(...rowsOf(answer))
    cursor = answer.nextCursor
  } while (cursor !== null)
  return rows
}

export interface RoomTypeSetupView {
  id: string
  name: string
  /** How many people a room of the type sleeps. */
  capacity: number
  /** A night in a room of the type, VAT included. */
  rate: number
  active: boolean
  /** Its rooms in use, and those taken out of use. */
  rooms: number
  roomsOff: number
}
export interface RoomSetupView {
  id: string
  number: string
  floor: number
  typeId: string
  typeName: string
  active: boolean
}
export interface RatePlanSetupView {
  id: string
  name: string
  /** What the price includes, in the hotel's words; empty when nothing is said. */
  includes: string
  /** How much a night differs from the room type's price, in percent, up or down. */
  adjustPct: number
  active: boolean
}
export interface HotelSetupView {
  /** In the order the booking form offers them; those switched off included. */
  roomTypes: RoomTypeSetupView[]
  /** By number; those out of use included. */
  rooms: RoomSetupView[]
  ratePlans: RatePlanSetupView[]
  /** The currency the hotel's prices are in: its room types', or EUR while it has none. */
  currency: string
  /**
   * The place in the order a new room type and a new rate plan take: after the last one.
   * The server would put one added without a place before the others.
   */
  nextOrder: { roomType: number; ratePlan: number }
}

export function hotelSetupViewOf(types: RoomTypeResponse[], rooms: RoomResponse[], plans: RatePlanResponse[]): HotelSetupView {
  const inOrder = <Row extends { sortOrder: number; name: string }>(rows: Row[]) => [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
  const typeName = new Map(types.map((type) => [type.id, type.name]))
  return {
    roomTypes: inOrder(types).map((type) => ({
      id: type.id,
      name: type.name,
      capacity: type.capacity,
      rate: type.rate.amount / 100,
      active: type.isActive,
      rooms: rooms.filter((room) => room.roomTypeId === type.id && room.isActive).length,
      roomsOff: rooms.filter((room) => room.roomTypeId === type.id && !room.isActive).length,
    })),
    // "9" before "10", and "101A" after "101".
    rooms: [...rooms]
      .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }))
      .map((room) => ({ id: room.id, number: room.number, floor: room.floor, typeId: room.roomTypeId, typeName: typeName.get(room.roomTypeId) ?? '', active: room.isActive })),
    ratePlans: inOrder(plans).map((plan) => ({ id: plan.id, name: plan.name, includes: plan.includes ?? '', adjustPct: plan.adjustmentBp / 100, active: plan.isActive })),
    currency: types[0]?.rate.currency ?? DEFAULT_CURRENCY,
    nextOrder: { roomType: afterLast(types), ratePlan: afterLast(plans) },
  }
}

/** One more than the highest place in the order; 0 for the first. */
const afterLast = (rows: { sortOrder: number }[]): number => rows.reduce((highest, row) => Math.max(highest, row.sortOrder + 1), 0)

/** Everything a hotel lets, switched off or not. For whoever may set the hotel up. */
export async function getHotelSetup(unitId: string): Promise<HotelSetupView> {
  const base = accommodation(unitId)
  const [types, rooms, plans] = await Promise.all([
    everyPage<RoomTypesResponse, RoomTypeResponse>(`${base}/room-types?includeInactive=true`, (answer) => answer.roomTypes),
    everyPage<RoomsResponse, RoomResponse>(`${base}/rooms?includeInactive=true`, (answer) => answer.rooms),
    everyPage<RatePlansResponse, RatePlanResponse>(`${base}/rate-plans?includeInactive=true`, (answer) => answer.ratePlans),
  ])
  return hotelSetupViewOf(types, rooms, plans)
}

const count = (answer: Record<string, unknown>, field: string): number => (typeof answer[field] === 'number' ? answer[field] : 0)
/** "2026-12-24" as "24 Dec 2026"; the text as it came when it is not a date. */
const dayOf = (value: unknown): string => {
  const day = typeof value === 'string' ? parse(value, 'yyyy-MM-dd', new Date()) : new Date(Number.NaN)
  return Number.isNaN(day.getTime()) ? String(value) : format(day, 'd MMM yyyy')
}

/** What to say when the server refuses a change of the setup, by its error code (apps/api, routes/accommodation). */
const REFUSALS = {
  RoomTypeNameAlreadyExists: (answer: Record<string, unknown>) => `A room type called “${String(answer.name)}” exists already. If it is switched off, switch it back on.`,
  CannotUpdateInactiveRoomType: 'This room type is switched off. Switch it on to change it.',
  RoomTypeHasActiveRooms: (answer: Record<string, unknown>) => {
    const rooms = count(answer, 'activeRooms')
    return `${rooms === 1 ? '1 room of this type is' : `${rooms} rooms of this type are`} in use. Take ${rooms === 1 ? 'it' : 'them'} out of use first.`
  },
  NegativeRate: 'A price cannot be below zero.',
  RoomNumberAlreadyExists: (answer: Record<string, unknown>) => `A room ${String(answer.number)} exists already. If it is out of use, bring it back.`,
  CannotUpdateInactiveRoom: 'This room is out of use. Bring it back to change it.',
  RoomIsHeld: (answer: Record<string, unknown>) => {
    const held = count(answer, 'reservations')
    return `Nothing was changed. ${held === 1 ? '1 reservation holds' : `${held} reservations hold`} this room, until ${dayOf(answer.until)}. Move or cancel ${held === 1 ? 'it' : 'them'} first.`
  },
  RoomTypeInactive: 'The room type is switched off. Switch the room type on first.',
  RatePlanNameAlreadyExists: (answer: Record<string, unknown>) => `A rate plan called “${String(answer.name)}” exists already. If it is switched off, switch it back on.`,
  CannotUpdateInactiveRatePlan: 'This rate plan is switched off. Switch it on to change it.',
  InvalidAdjustment: 'A rate plan changes the price by 90% less at most, and by 300% more at most.',
  TaxClassInactive: 'One of those tax classes is no longer in use. Choose another.',
  tax_class_not_found: 'One of those tax classes does not belong to this property’s company.',
  InvalidTouristTax: 'The tourist tax cannot be below zero.',
  TouristTaxAccountNotUsable: (answer: Record<string, unknown>) =>
    answer.reason === 'not_a_liability' ? 'The tourist tax is owed to a liability account. Choose another account.' : 'That account can no longer be posted to. Choose another.',
  room_type_not_found: 'The room type was not found. It may belong to another property.',
  room_not_found: 'The room was not found. It may belong to another property.',
  rate_plan_not_found: 'The rate plan was not found. It may belong to another property.',
  BusinessUnitInactive: 'This property is closed, so nothing can be changed.',
  module_not_enabled: 'Rooms and reservations are switched off for this property.',
} as const

const refused = <T>(request: () => Promise<T>): Promise<T> => withSentences(request, REFUSALS)
const switchOf = (active: boolean) => (active ? 'reactivate' : 'deactivate')

export interface RoomTypeFields {
  name: string
  capacity: number
  /** A night, VAT included, in whole currency units. */
  rate: number
}

/**
 * Adds a room type, offered to new bookings at once. `place` is the hotel's own currency and
 * where the type goes in the order (`HotelSetupView.currency` and `.nextOrder.roomType`).
 */
export async function addRoomType(unitId: string, fields: RoomTypeFields, place: { currency: string; order: number }): Promise<{ name: string }> {
  const body = { name: fields.name.trim(), capacity: fields.capacity, rate: { amount: minorUnitsOf(fields.rate), currency: place.currency }, sortOrder: place.order }
  return refused(() => apiPost<RoomTypeResponse>(`${accommodation(unitId)}/room-types`, body))
}

/** Changes what is given of a room type. A new price is for bookings made from now on: a reservation keeps the price it was made at. */
export async function changeRoomType(unitId: string, id: string, changes: Partial<RoomTypeFields>, currency: string): Promise<{ name: string }> {
  const body = {
    ...(changes.name === undefined ? {} : { name: changes.name.trim() }),
    ...(changes.capacity === undefined ? {} : { capacity: changes.capacity }),
    ...(changes.rate === undefined ? {} : { rate: { amount: minorUnitsOf(changes.rate), currency } }),
  }
  return refused(() => apiPatch<RoomTypeResponse>(`${accommodation(unitId)}/room-types/${encodeURIComponent(id)}`, body))
}

/** Switches a room type off, which the server refuses while one of its rooms is in use, or back on. */
export const setRoomTypeActive = (unitId: string, id: string, active: boolean): Promise<{ name: string }> =>
  refused(() => apiPost<RoomTypeResponse>(`${accommodation(unitId)}/room-types/${encodeURIComponent(id)}/${switchOf(active)}`))

export interface RoomFields {
  number: string
  floor: number
}

/** Adds a room of a type. The type of a room is said once: it cannot be changed afterwards. */
export const addRoom = (unitId: string, room: RoomFields & { roomTypeId: string }): Promise<{ number: string }> =>
  refused(() => apiPost<RoomResponse>(`${accommodation(unitId)}/rooms`, { roomTypeId: room.roomTypeId, number: room.number.trim(), floor: room.floor }))

/** Changes a room's number or floor. Its reservations follow: they hold the room, not its number. */
export async function changeRoom(unitId: string, id: string, changes: Partial<RoomFields>): Promise<{ number: string }> {
  const body = { ...(changes.number === undefined ? {} : { number: changes.number.trim() }), ...(changes.floor === undefined ? {} : { floor: changes.floor }) }
  return refused(() => apiPatch<RoomResponse>(`${accommodation(unitId)}/rooms/${encodeURIComponent(id)}`, body))
}

/** Takes a room out of use, which the server refuses while a reservation holds it for a night to come, or brings it back. */
export const setRoomActive = (unitId: string, id: string, active: boolean): Promise<{ number: string }> =>
  refused(() => apiPost<RoomResponse>(`${accommodation(unitId)}/rooms/${encodeURIComponent(id)}/${switchOf(active)}`))

export interface RatePlanFields {
  name: string
  /** What the price includes; empty for nothing said. */
  includes: string
  adjustPct: number
}

/** Adds a rate plan, offered to new bookings at once. `order` is its place in the list (`HotelSetupView.nextOrder.ratePlan`). */
export async function addRatePlan(unitId: string, fields: RatePlanFields, order: number): Promise<{ name: string }> {
  const includes = fields.includes.trim()
  const body = { name: fields.name.trim(), adjustmentBp: basisPointsOf(fields.adjustPct), sortOrder: order, ...(includes === '' ? {} : { includes }) }
  return refused(() => apiPost<RatePlanResponse>(`${accommodation(unitId)}/rate-plans`, body))
}

/** Changes what is given of a rate plan; an emptied `includes` is cleared. A reservation keeps the price it was made at. */
export async function changeRatePlan(unitId: string, id: string, changes: Partial<RatePlanFields>): Promise<{ name: string }> {
  const body = {
    ...(changes.name === undefined ? {} : { name: changes.name.trim() }),
    ...(changes.includes === undefined ? {} : { includes: changes.includes.trim() === '' ? null : changes.includes.trim() }),
    ...(changes.adjustPct === undefined ? {} : { adjustmentBp: basisPointsOf(changes.adjustPct) }),
  }
  return refused(() => apiPatch<RatePlanResponse>(`${accommodation(unitId)}/rate-plans/${encodeURIComponent(id)}`, body))
}

export const setRatePlanActive = (unitId: string, id: string, active: boolean): Promise<{ name: string }> =>
  refused(() => apiPost<RatePlanResponse>(`${accommodation(unitId)}/rate-plans/${encodeURIComponent(id)}/${switchOf(active)}`))

/** The departments a charge can go under, in the order a bill lists them. */
const CHARGE_DEPARTMENTS: ChargeDepartmentResponse[] = ['minibar', 'restaurant', 'bar', 'laundry', 'other']

export interface BillSettingsView {
  /** The tax class of a room night. */
  roomTaxClassId: string
  /** The tax class of each department a charge can go under; null: nothing can be charged under it. */
  departmentTaxClasses: Record<string, string | null>
  /** Per person per night, in whole currency units: `summer` for nights from 1 April to 30 September. */
  touristTaxSummer: number
  touristTaxWinter: number
  /** The account the tourist tax is owed to; null: a bill with tourist tax on it cannot be invoiced. */
  touristTaxAccountId: string | null
}
export interface BillSetupView {
  /** null until the settings are saved for the first time: the hotel has no bills until then. */
  settings: BillSettingsView | null
  /** The currency the tourist tax is in; null until the settings are saved. */
  currency: string | null
  departments: { key: string; label: string }[]
  /** The tax classes of the hotel's company. One that is no longer in use is listed only to name what is set. */
  taxClasses: { id: string; name: string; rates: string; active: boolean }[]
  /** The company's accounts the tourist tax can be owed to. */
  accounts: { id: string; label: string }[]
}

export function billSetupViewOf(settings: BillSettingsResponse | null, taxClasses: TaxClassResponse[], accounts: LedgerAccountResponse[]): BillSetupView {
  return {
    settings: settings
      ? {
          roomTaxClassId: settings.roomTaxClassId,
          departmentTaxClasses: Object.fromEntries(CHARGE_DEPARTMENTS.map((department) => [department, settings.departmentTaxClasses[department] ?? null])),
          touristTaxSummer: settings.touristTax.summer / 100,
          touristTaxWinter: settings.touristTax.winter / 100,
          touristTaxAccountId: settings.touristTaxAccountId,
        }
      : null,
    currency: settings?.touristTax.currency ?? null,
    departments: CHARGE_DEPARTMENTS.map((department) => ({ key: department, label: billDepartmentLabel(department) })),
    taxClasses: [...taxClasses]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((taxClass) => ({ id: taxClass.id, name: taxClass.name, rates: taxRatesLabel(taxClass.vatRateBp, taxClass.consumptionTaxRateBp), active: taxClass.isActive })),
    accounts: [...accounts].sort((a, b) => a.code.localeCompare(b.code)).map((account) => ({ id: account.id, label: `${account.code} · ${account.name}` })),
  }
}

/**
 * The hotel's bill settings with what they are chosen from: the tax classes
 * of the hotel's company and its liability accounts. Only an owner can read
 * those two lists, so only an owner is shown the screen.
 */
export async function getBillSetup(unitId: string, companyId: string): Promise<BillSetupView> {
  const company = encodeURIComponent(companyId)
  const settings = apiGet<BillSettingsResponse>(`${accommodation(unitId)}/bill-settings`).catch((error: unknown) => {
    // A hotel that has not set them yet.
    if (error instanceof ApiError && error.code === 'bill_settings_not_found') return null
    throw error
  })
  const [current, taxClasses, accounts] = await Promise.all([
    settings,
    everyPage<TaxClassesResponse, TaxClassResponse>(`/v1/tax-classes?legalEntityId=${company}&includeInactive=true`, (answer) => answer.taxClasses),
    everyPage<LedgerAccountsResponse, LedgerAccountResponse>(`/v1/accounts?legalEntityId=${company}&accountType=liability&isPostable=true`, (answer) => answer.accounts),
  ])
  return billSetupViewOf(current, taxClasses, accounts)
}

/**
 * Saves the bill settings whole: the server replaces what was there. They
 * are read when a bill is, so a change applies to every bill not yet
 * invoiced, the nights already stayed included.
 */
export async function saveBillSettings(unitId: string, settings: BillSettingsView, currency: string): Promise<void> {
  const body = {
    roomTaxClassId: settings.roomTaxClassId,
    departmentTaxClasses: settings.departmentTaxClasses,
    touristTax: { summer: minorUnitsOf(settings.touristTaxSummer), winter: minorUnitsOf(settings.touristTaxWinter), currency },
    touristTaxAccountId: settings.touristTaxAccountId,
  }
  await refused(() => apiPut<BillSettingsResponse>(`${accommodation(unitId)}/bill-settings`, body))
}
