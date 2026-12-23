import { format, parse } from 'date-fns'

import { ApiError, apiGet, apiPatch, apiPost } from '../api/http'
import type {
  BillDepartmentResponse,
  BookingOptionsResponse,
  FrontDeskResponse,
  GuestBillResponse,
  HousekeepingBoardResponse,
  HotelRevenueResponse,
  HotelTodayResponse,
  HousekeepingTaskResponse,
  MyHousekeepingResponse,
  PriceResponse,
  ReservationResponse,
  ReservationWithNewDatesResponse,
  ReservationsResponse,
  RoomBoardEntryResponse,
  RoomBoardResponse,
  RoomChoicesResponse,
  RoomDetailResponse,
  RoomOutOfOrderResponse,
  RoomStatusResponse,
  GuestOptionsResponse,
  GuestReportResponse,
  StayGuestResponse,
  StayGuestsResponse,
  StayInvoiceResponse,
  StaysToRegisterResponse,
  TillReceiptResponse,
  UnpaidStaysResponse,
} from '../api/types'

import { asDeskOperator } from './desk'
import { ActionError, withSentences } from './errors'

/**
 * A hotel's rooms, reservations and front desk, read from and written to the
 * accommodation module of this system.
 *
 * The views keep the shapes the screens were built for in the original
 * frontend, with three differences that follow from what the server holds
 * so far (ADR 0024, the first two slices):
 *
 * - No balance and no guest profile on a reservation, no expected time of
 *   arrival, and of a room no maintenance, cleans or lost property. Those
 *   arrive with the slices that record them. A field the server does not
 *   hold is left out, never invented.
 * - A reservation is read and changed by the venue's id and its own, where
 *   the original needed only its own.
 * - `history[].by` is a user's id, not a name: the server has no directory
 *   of users to read names from. The screen says who it can.
 *
 * Amounts are in whole currency units (118 is 118,00), as the screens format
 * them: the API's minor units are converted once, here, for display. Dates
 * are local midnights, as the screens compare them; on the wire they are
 * `YYYY-MM-DD`. Nothing computed from a view is sent back as an amount: a
 * reservation is made without a price, and the server works it out.
 */

const DAY = 'yyyy-MM-dd'
const accommodation = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}/accommodation`
const fromWire = (day: string): Date => parse(day, DAY, new Date())
const toWire = (day: Date): string => format(day, DAY)
const units = (price: PriceResponse): number => price.amount / 100

/**
 * What to say when the server refuses a write, by its error code. The codes
 * are the accommodation module's (apps/api, routes/accommodation); a refusal
 * that is not here gets the general sentence of `actionMessage`.
 */
const REFUSALS = {
  NoRoomFree: 'No room of this type is free for every night of the stay.',
  RoomNotFree: 'That room is held for one of the nights.',
  RoomInactive: 'That room is out of use.',
  RoomNotOfType: 'That room is of another type.',
  RoomTypeInactive: 'That room type is no longer offered.',
  RatePlanInactive: 'That rate plan is no longer offered.',
  TooManyGuests: (answer: Record<string, unknown>) => `A room of this type sleeps ${String(answer.capacity)}.`,
  ArrivalInThePast: 'The arrival cannot be in the past.',
  InvalidDates: 'The departure must be after the arrival, and a stay is at most a year.',
  DepartureInThePast: 'The departure cannot be in the past. A guest in the house leaves today at the earliest.',
  ArrivalFixedAfterCheckIn: 'The guest is in the house: the day they arrived cannot be changed.',
  TermsFixedAfterCheckIn: 'The guest is in the house: the room type, the rate plan and the price can no longer be changed.',
  RateCurrencyDiffers: 'That room type is priced in another currency than this stay.',
  ReservationNotChangeable: (answer: Record<string, unknown>) => `This reservation is ${String(answer.status).replace('-', ' ')} and cannot be changed.`,
  StayRoomTaken: (answer: Record<string, unknown>) => {
    const codes = Array.isArray(answer.inTheWay) ? answer.inTheWay.map((entry: { code?: unknown }) => String(entry.code)) : []
    return `Nothing was changed. Room ${String(answer.number)} is held for one of those nights by ${codes.length === 1 ? `reservation ${codes[0]}` : `reservations ${codes.join(', ')}`}. Move ${codes.length === 1 ? 'it' : 'them'} to another room first, or move this guest.`
  },
  FewerThanGuestsEntered: (answer: Record<string, unknown>) => `${String(answer.entered)} guests are entered on this stay already. Take one off the stay first.`,
  InvalidGuests: 'A stay has at least one adult.',
  StatusChangeNotAllowed: (answer: Record<string, unknown>) => `This reservation is ${String(answer.status).replace('-', ' ')} and cannot be changed.`,
  TooEarlyForNoShow: 'A guest can be marked as a no-show from the day of arrival.',
  ReservationHoldsNoRoom: 'This reservation no longer holds a room.',
  TooEarlyForCheckIn: 'A guest can be checked in from the day of arrival.',
  StayHasEnded: 'No night of this stay is left. Mark the guest as a no-show and take a new reservation.',
  RoomOutOfOrder: (answer: Record<string, unknown>) => `Room ${String(answer.number)} is out of order.`,
  RoomOccupied: (answer: Record<string, unknown>) => `A guest is in room ${String(answer.number)}. Check them out or move them first.`,
  RoomNotReady: (answer: Record<string, unknown>) => `Room ${String(answer.number)} is not ready: it is ${String(answer.housekeepingStatus)}.`,
  RoomHoldsCannotMove: (answer: Record<string, unknown>) => {
    const codes = Array.isArray(answer.reservations) ? answer.reservations.map((entry: { code?: unknown }) => String(entry.code)) : []
    return `Nothing was changed. No other room of the type is free for ${codes.length === 1 ? `reservation ${codes[0]}` : `reservations ${codes.join(', ')}`}. Move or cancel ${codes.length === 1 ? 'it' : 'them'} first.`
  },
  room_not_found: 'The room was not found. It may belong to another property.',
  BillNotSetUp: 'This property has no bill settings yet: the tourist tax and the tax class of each department. Nothing can be shown or added until they are set.',
  ChargeNotAllowed: (answer: Record<string, unknown>) => `This reservation is ${String(answer.status).replace('-', ' ')}: nothing can be charged to it.`,
  DepartmentNotSetUp: 'This department has no tax class at this property, so nothing can be charged under it.',
  ChargeAlreadyRemoved: 'That charge was taken off the bill already.',
  NotACharge: 'That line took a charge off. It cannot be taken off itself.',
  UnknownBillLine: 'One of those lines is no longer on the bill. Nothing was moved.',
  BillLinesNotMovable: 'This reservation is closed.',
  BillNotSettled: (answer: Record<string, unknown>) => {
    const owed = typeof answer.owed === 'object' && answer.owed !== null ? (answer.owed as { amount?: unknown }).amount : undefined
    return `${typeof owed === 'number' ? `${(owed / 100).toFixed(2)} EUR is` : 'Something is'} still to pay on this stay. Take the payment, or say why the guest leaves without paying.`
  },
  BillAlreadyInvoiced: (answer: Record<string, unknown>) => `${answer.bill === 2 ? 'Bill B' : 'Bill A'} has been paid and has its invoice. Nothing on it can be changed.`,
  BillNotPayable: (answer: Record<string, unknown>) => `This reservation is ${String(answer.status).replace('-', ' ')}: a bill is paid when the stay ends.`,
  NothingToPay: 'There is nothing on that bill to pay.',
  InvoiceAlreadyCancelled: (answer: Record<string, unknown>) => `That invoice was cancelled already, by receipt ${String(answer.cancellationReceiptNumber)}.`,
  ReceiptAlreadyCancelled: 'The till has cancelled that receipt already.',
  InvalidCancellationReason: 'Say why the invoice is cancelled, in at most 500 characters.',
  stay_invoice_not_found: 'The invoice was not found on this bill.',
  HousekeepingTaskNotOpen: 'That room is finished already. It can no longer be given to someone or started.',
  HousekeepingTaskNotFinished: 'A room is inspected after it has been cleaned.',
  StaffMemberNotAtVenue: 'That person does not work at this property any more.',
  housekeeping_task_not_found: 'That room is no longer on the housekeeping list.',
  TouristTaxAccountNotSet: 'This property has not said which account the tourist tax is owed to, so a bill with tourist tax on it cannot be invoiced. It is set with the bill settings.',
  // The till's own refusals: a guest's invoice is a receipt of the till.
  NoOpenShift: 'The reception\'s drawer has not been counted in. Open the shift at the reception\'s register in the till app, then try again.',
  // Only an invoice is cancelled at the desk; the till asks for this permission there and for taking cash back.
  staff_not_permitted: 'The person logged in at the desk may not cancel invoices. Someone who may has to do it: choose "Someone else".',
  StaffMemberHasNoOib: 'An invoice must carry the OIB of whoever issues it, and this person has none on record. Add it under staff, or let a colleague take the payment.',
  // An invoice in a company's name (ADR 0022, "A receipt with a buyer").
  BusinessCashLimitExceeded: (answer: Record<string, unknown>) => {
    const euros = (key: string) => {
      const value = answer[key]
      const amount = typeof value === 'object' && value !== null ? (value as { amount?: unknown }).amount : undefined
      return typeof amount === 'number' ? `${(amount / 100).toFixed(2)} EUR` : undefined
    }
    const limit = euros('limit')
    const total = euros('total')
    return `A business may pay another ${limit ? `at most ${limit}` : 'only so much'} in cash for one invoice${total ? `, and this one comes to ${total}` : ''}. Nothing was taken. Take a card instead.`
  },
  invalid_buyer_oib: 'That is not a valid OIB: eleven digits with the right check digit. Nothing was taken.',
  TillNotSetUp: 'The till of this property is not set up: it has no ledger accounts yet.',
  TillRegisterNotUsable: 'That register cannot issue a receipt now: it, its cash register or its premises is out of use, or it has no cash account.',
  till_register_not_found: 'That register does not belong to this property.',
  AccountingPeriodClosed: 'The accounting period of today is closed, so no invoice can be issued. Ask whoever keeps the books.',
  LedgerRefused: 'The ledger refused the invoice, so nothing was issued. The accounts in the till\'s or the bill\'s settings need looking at.',
  PassThroughAccountNotUsable: 'The account the tourist tax is owed to can no longer be posted to. It is set with the bill settings.',
  TaxClassNotFound: 'A tax class on this bill no longer exists, so no invoice can be issued.',
  ClientRequestIdAlreadyUsed: 'That payment was sent before for something else. Close this window and try again.',
  stay_charge_not_found: 'The charge was not found on this bill.',
  reservation_not_found: 'The reservation was not found. It may belong to another property.',
  BusinessUnitInactive: 'This property is closed, so nothing can be changed.',
  module_not_enabled: 'Rooms and reservations are switched off for this property.',
} as const

export type HotelReservationStatus = ReservationResponse['status']

export interface HotelReservationView {
  id: string
  code: string
  unitId: string
  guestName: string
  guestEmail?: string
  guestPhone?: string
  adults: number
  children: number
  roomTypeId: string
  roomTypeName: string
  /** The room it holds; for a cancelled reservation or a no-show, the room it held. */
  roomId: string
  roomNumber: string
  arrival: Date
  departure: Date
  nights: number
  ratePlanId: string
  ratePlanName: string
  /** Per night, for the room, VAT included. */
  rate: number
  channel: string
  status: HotelReservationStatus
  requests?: string
  checkedInAt?: Date
  checkedOutAt?: Date
  /** `by` is a user's id. */
  history: { status: HotelReservationStatus; at: Date; by: string; note?: string }[]
  /** Every change of its dates and every correction of its guest, oldest first. `by` is a user's id. */
  changes: StayChangeView[]
}

/** A stay's dates and room, before or after a change. */
export interface StayOnRecordView {
  arrival: Date
  departure: Date
  room: string
}

/** One change of a reservation after it was made. A correction of the guest says what was corrected, in the screens' words, never the values. */
export type StayChangeView =
  | { kind: 'dates'; at: Date; by: string; from: StayOnRecordView; to: StayOnRecordView }
  | { kind: 'guest'; at: Date; by: string; fields: string[] }
  | { kind: 'terms'; at: Date; by: string; from: StayTermsView; to: StayTermsView }

/** What a reservation was sold as before or after a change: room type, rate plan, room, and the price of a night with VAT. */
export interface StayTermsView {
  roomType: string
  ratePlan: string
  room: string
  rate: number
}
const stayTermsOf = (terms: { roomType: string; ratePlan: string; room: string; rate: PriceResponse }): StayTermsView => ({ roomType: terms.roomType, ratePlan: terms.ratePlan, room: terms.room, rate: units(terms.rate) })

// The server's `requests` is the reservation's note: the screens keep "requests" for the tasks a guest's wish becomes.
const GUEST_FIELD: Readonly<Record<string, string>> = { guestName: 'name', guestEmail: 'email', guestPhone: 'phone', adults: 'adults', children: 'children', requests: 'note' }
const stayOnRecordOf = (stay: { arrival: string; departure: string; room: string }): StayOnRecordView => ({ arrival: fromWire(stay.arrival), departure: fromWire(stay.departure), room: stay.room })

/** From the API's reservation to the view the screens read. Exported for its test. */
export function reservationViewOf(reservation: ReservationResponse): HotelReservationView {
  return {
    id: reservation.id,
    code: reservation.code,
    unitId: reservation.businessUnitId,
    guestName: reservation.guestName,
    ...(reservation.guestEmail === null ? {} : { guestEmail: reservation.guestEmail }),
    ...(reservation.guestPhone === null ? {} : { guestPhone: reservation.guestPhone }),
    adults: reservation.adults,
    children: reservation.children,
    roomTypeId: reservation.roomTypeId,
    roomTypeName: reservation.roomTypeName,
    roomId: reservation.roomId,
    roomNumber: reservation.roomNumber,
    arrival: fromWire(reservation.arrival),
    departure: fromWire(reservation.departure),
    nights: reservation.nights,
    ratePlanId: reservation.ratePlanId,
    ratePlanName: reservation.ratePlanName,
    rate: units(reservation.rate),
    channel: reservation.channel,
    status: reservation.status,
    ...(reservation.requests === null ? {} : { requests: reservation.requests }),
    ...(reservation.checkedInAt === null ? {} : { checkedInAt: new Date(reservation.checkedInAt) }),
    ...(reservation.checkedOutAt === null ? {} : { checkedOutAt: new Date(reservation.checkedOutAt) }),
    history: reservation.history.map((event) => ({
      status: event.status,
      at: new Date(event.at),
      by: event.by,
      ...(event.note === null ? {} : { note: event.note }),
    })),
    changes: reservation.changes.map((change) =>
      change.kind === 'dates'
        ? { kind: 'dates', at: new Date(change.at), by: change.by, from: stayOnRecordOf(change.from), to: stayOnRecordOf(change.to) }
        : change.kind === 'terms'
          ? { kind: 'terms', at: new Date(change.at), by: change.by, from: stayTermsOf(change.from), to: stayTermsOf(change.to) }
          : { kind: 'guest', at: new Date(change.at), by: change.by, fields: change.fields.map((field) => GUEST_FIELD[field] ?? field) },
    ),
  }
}

export type RoomStatus = RoomStatusResponse

/** A room as the reception sees it. */
export interface RoomView {
  id: string
  number: string
  floor: number
  typeId: string
  typeName: string
  /** Occupied when a guest is checked in to it; otherwise how clean it is, or out of order. */
  status: RoomStatus
  outOfOrder?: { since: Date; reason: string }
  /** The guest in the room now. */
  guest?: { reservationId: string; guestName: string; departure: Date }
  /** The next guest due into the room, when that is today or was earlier and they have not come. */
  arrivingToday?: { reservationId: string; guestName: string }
  /** The next reservation that holds the room and whose guest has not come. */
  nextArrival?: { reservationId: string; guestName: string; arrival: Date }
}

/** From the API's room to the view the screens read. `today` is the venue's own date, as the server read it. */
function roomViewOf(room: RoomBoardEntryResponse, today: Date): RoomView {
  const next = room.next === null ? undefined : { reservationId: room.next.reservationId, guestName: room.next.guestName, arrival: fromWire(room.next.arrival) }
  return {
    id: room.id,
    number: room.number,
    floor: room.floor,
    typeId: room.roomTypeId,
    typeName: room.roomTypeName,
    status: room.status,
    ...(room.outOfOrder === null ? {} : { outOfOrder: { since: new Date(room.outOfOrder.since), reason: room.outOfOrder.reason } }),
    ...(room.guest === null ? {} : { guest: { reservationId: room.guest.reservationId, guestName: room.guest.guestName, departure: fromWire(room.guest.departure) } }),
    ...(next && next.arrival <= today ? { arrivingToday: { reservationId: next.reservationId, guestName: next.guestName } } : {}),
    ...(next ? { nextArrival: next } : {}),
  }
}

/** From the API's room board to the views the screens read. Exported for its test. */
export function roomViewsOf(board: RoomBoardResponse): RoomView[] {
  const today = fromWire(board.today)
  return board.rooms.map((room) => roomViewOf(room, today))
}

/** Every room of the venue in door-number order, with its status, the guest in it and who is due next. */
export const listRooms = async (unitId: string): Promise<RoomView[]> => roomViewsOf(await apiGet<RoomBoardResponse>(`${accommodation(unitId)}/room-board`))

export interface RoomDetailView extends RoomView {
  /** Recent and coming stays, newest first. */
  stays: { reservationId: string; code: string; guestName: string; arrival: Date; departure: Date; status: HotelReservationStatus }[]
}

/** From the API's room with its stays to the view the drawer reads. Exported for its test. */
export function roomDetailViewOf(answer: RoomDetailResponse): RoomDetailView {
  return {
    ...roomViewOf(answer.room, fromWire(answer.today)),
    stays: answer.stays.map((stay) => ({ ...stay, arrival: fromWire(stay.arrival), departure: fromWire(stay.departure) })),
  }
}

/** One room with its stays. */
export const getRoom = async (unitId: string, roomId: string): Promise<RoomDetailView> =>
  roomDetailViewOf(await apiGet<RoomDetailResponse>(`${accommodation(unitId)}/room-board/${encodeURIComponent(roomId)}`))

export interface FrontDeskView {
  /** The venue's own date. */
  date: Date
  /** Due and not yet in: today's arrivals, and anyone who was due earlier and has not come. */
  arrivals: HotelReservationView[]
  /** Everyone in the house, by room. */
  inHouse: HotelReservationView[]
  /** In the house and due out: their stay ends today, or ended earlier. */
  departures: HotelReservationView[]
  counts: { arrivalsDue: number; arrived: number; departuresDue: number; departed: number; inHouse: number; roomsReady: number }
  /** `occupancy`: occupied rooms as a share of the rooms that are not out of order. */
  rooms: { total: number; occupied: number; outOfOrder: number; occupancy: number }
}

/** From the API's front desk to the view the screen reads. Exported for its test. */
export function frontDeskViewOf(desk: FrontDeskResponse): FrontDeskView {
  const { total, occupied, outOfOrder, ready } = desk.rooms
  return {
    date: fromWire(desk.today),
    arrivals: desk.arrivals.map(reservationViewOf),
    inHouse: desk.inHouse.map(reservationViewOf),
    departures: desk.departures.map(reservationViewOf),
    counts: {
      arrivalsDue: desk.arrivals.length,
      arrived: desk.checkedInToday,
      departuresDue: desk.departures.length,
      departed: desk.checkedOutToday,
      inHouse: desk.inHouse.length,
      roomsReady: ready,
    },
    rooms: { total, occupied, outOfOrder, occupancy: occupied / Math.max(1, total - outOfOrder) },
  }
}

/** Front desk: who is due in, who is in the house and who is due out, and how full the house is. */
export const getFrontDesk = async (unitId: string): Promise<FrontDeskView> => frontDeskViewOf(await apiGet<FrontDeskResponse>(`${accommodation(unitId)}/front-desk`))

/** More pages than this means something is wrong with the cursor, not that a hotel has 10,000 reservations in three months. */
const MAX_PAGES = 50

/** The fewest characters a search for a stay takes; the server refuses fewer (apps/api, ADR 0014). */
export const STAY_SEARCH_MIN_LENGTH = 2

/** One page of what a search for a stay found, and what opens the next page; `null` when there is none. */
export interface FoundStaysView {
  stays: HotelReservationView[]
  next: string | null
}

/**
 * Finds any stay of the property, whatever its dates or status, the newest
 * arrival first: by part of the guest's name (letter case and the marks of
 * č, ć, đ, š and ž do not matter), by the reservation's number, or by the
 * room. Fifty at a time; `page` is the `next` of the page before.
 */
export async function findHotelStays(unitId: string, search: string, page: string | null = null): Promise<FoundStaysView> {
  const params = new URLSearchParams({ search: search.trim() })
  if (page !== null) params.set('cursor', page)
  const answer = await apiGet<ReservationsResponse>(`${accommodation(unitId)}/reservations?${params.toString()}`)
  return { stays: answer.reservations.map(reservationViewOf), next: answer.nextCursor }
}

/** Reservations that touch a period, by arrival and then by guest: the booking chart and the reservations list. */
export async function listHotelReservations(unitId: string, filter: { from?: Date; to?: Date; statuses?: HotelReservationStatus[] } = {}): Promise<HotelReservationView[]> {
  const params = new URLSearchParams({ limit: '200' })
  if (filter.from) params.set('from', toWire(filter.from))
  if (filter.to) params.set('to', toWire(filter.to))
  if (filter.statuses && filter.statuses.length > 0) params.set('status', filter.statuses.join(','))

  const all: ReservationResponse[] = []
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await apiGet<ReservationsResponse>(`${accommodation(unitId)}/reservations?${params.toString()}`)
    all.push(...answer.reservations)
    if (answer.nextCursor === null) {
      return all.map(reservationViewOf).sort((a, b) => a.arrival.getTime() - b.arrival.getTime() || a.guestName.localeCompare(b.guestName))
    }
    params.set('cursor', answer.nextCursor)
  }
  throw new Error('The list of reservations did not end. Try again.')
}

export const getHotelReservation = async (unitId: string, reservationId: string): Promise<HotelReservationView> =>
  reservationViewOf(await apiGet<ReservationResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}`))

export interface RoomChoiceView {
  id: string
  number: string
  floor: number
  status: RoomStatus
  /** Clean or inspected, with nobody in it: a guest can go in now. */
  ready: boolean
  /** The room the reservation holds. */
  held: boolean
}

/** The room a reservation holds, and the rooms of its type that are free for its nights, each with what it shows now. */
export const listRoomChoices = async (unitId: string, reservationId: string): Promise<RoomChoiceView[]> =>
  (await apiGet<RoomChoicesResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/room-choices`)).rooms.map((room) => ({
    id: room.id,
    number: room.number,
    floor: room.floor,
    status: room.status,
    ready: room.ready,
    held: room.held,
  }))

export interface HotelBookingOptionsView {
  /** `rate`: per night, for the room, VAT included. */
  roomTypes: { id: string; name: string; capacity: number; rate: number }[]
  /** `adjustPct`: how much a night differs from the room type's price, in percent, up or down. */
  ratePlans: { id: string; name: string; includes: string; adjustPct: number }[]
  channels: string[]
}

/** From the API's booking options to the view the screens read. Exported for its test. */
export function bookingOptionsViewOf(options: BookingOptionsResponse): HotelBookingOptionsView {
  return {
    roomTypes: options.roomTypes.map((type) => ({ id: type.id, name: type.name, capacity: type.capacity, rate: units(type.rate) })),
    ratePlans: options.ratePlans.map((plan) => ({ id: plan.id, name: plan.name, includes: plan.includes ?? '', adjustPct: plan.adjustmentBp / 100 })),
    channels: options.channels,
  }
}

/** What a new reservation can choose from. */
export const getHotelBookingOptions = async (unitId: string): Promise<HotelBookingOptionsView> =>
  bookingOptionsViewOf(await apiGet<BookingOptionsResponse>(`${accommodation(unitId)}/booking-options`))

/**
 * The price of a night under a rate plan, as the server will work it out:
 * the room type's price moved by the plan's percentage and rounded to the
 * cent, half up. For the hint on the booking form. The reservation the
 * server returns carries the price that counts.
 */
export function nightlyRateOf(roomTypeRate: number, adjustPct: number): number {
  const cents = Math.round(roomTypeRate * 100)
  const basisPoints = Math.round(adjustPct * 100)
  return Math.floor((cents * (10_000 + basisPoints) + 5_000) / 10_000) / 100
}

export interface NewHotelReservation {
  unitId: string
  /** One id for every attempt to send this reservation, so that a second tap holds no second room. */
  clientRequestId: string
  guestName: string
  email?: string
  adults: number
  children?: number
  roomTypeId: string
  arrival: Date
  departure: Date
  ratePlanId: string
  channel?: string
  requests?: string
}

/**
 * Takes a reservation and holds a room of the chosen type for it. It is
 * confirmed at once: the reception takes it with the guest's word. No price
 * is sent; the server works it out and it comes back on the reservation.
 */
export async function createHotelReservation(input: NewHotelReservation): Promise<HotelReservationView> {
  const requests = input.requests?.trim()
  const body = {
    clientRequestId: input.clientRequestId,
    guestName: input.guestName,
    ...(input.email ? { guestEmail: input.email } : {}),
    adults: input.adults,
    ...(input.children === undefined ? {} : { children: input.children }),
    roomTypeId: input.roomTypeId,
    arrival: toWire(input.arrival),
    departure: toWire(input.departure),
    ratePlanId: input.ratePlanId,
    ...(input.channel ? { channel: input.channel } : {}),
    ...(requests ? { requests } : {}),
    status: 'confirmed',
  }
  return reservationViewOf(await withSentences(() => apiPost<ReservationResponse>(`${accommodation(input.unitId)}/reservations`, body), REFUSALS))
}

const ACTION: Record<'confirmed' | 'cancelled' | 'no-show', string> = { confirmed: 'confirm', cancelled: 'cancel', 'no-show': 'no-show' }

/** Confirms a reservation, cancels it, or marks a guest who never came as a no-show. The last two free the room. */
export async function setHotelReservationStatus(
  unitId: string,
  reservationId: string,
  status: 'confirmed' | 'cancelled' | 'no-show',
  options: { note?: string } = {},
): Promise<HotelReservationView> {
  const note = options.note?.trim()
  return reservationViewOf(
    await withSentences(
      () => apiPost<ReservationResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/${ACTION[status]}`, note ? { note } : {}),
      REFUSALS,
    ),
  )
}

/** Moves a reservation to another room of its type that is free for the whole stay. */
/**
 * Changes a reservation's dates: a guest in the house stays longer or leaves
 * earlier (only the departure moves), a reservation that has not arrived
 * moves to other nights. A date left out stays as it is. The price of a
 * night stays the reservation's own. `movedFromRoom` is the number of the
 * room it held before, when the new nights took it to another of its type.
 */
export async function changeHotelReservationDates(unitId: string, reservationId: string, dates: { arrival?: Date; departure?: Date }): Promise<{ reservation: HotelReservationView; movedFromRoom?: string }> {
  const answer = await withSentences(
    () =>
      apiPost<ReservationWithNewDatesResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/dates`, {
        ...(dates.arrival === undefined ? {} : { arrival: toWire(dates.arrival) }),
        ...(dates.departure === undefined ? {} : { departure: toWire(dates.departure) }),
      }),
    REFUSALS,
  )
  return { reservation: reservationViewOf(answer), ...(answer.movedFromRoom === null ? {} : { movedFromRoom: answer.movedFromRoom }) }
}

/**
 * Gives a reservation that has not arrived another room type or rate plan,
 * and says what happens to the price of a night: `keep` it (an upgrade free
 * of charge) or take the `new` one, which the server works out as it does
 * for a new booking. No amount is sent. With a new type the server holds a
 * room of it for every night; `movedFromRoom` is the room it held before.
 */
export async function changeHotelReservationTerms(
  unitId: string,
  reservationId: string,
  terms: { roomTypeId?: string; ratePlanId?: string; price: 'keep' | 'new' },
): Promise<{ reservation: HotelReservationView; movedFromRoom?: string }> {
  const answer = await withSentences(
    () =>
      apiPost<ReservationWithNewDatesResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/terms`, {
        price: terms.price,
        ...(terms.roomTypeId === undefined ? {} : { roomTypeId: terms.roomTypeId }),
        ...(terms.ratePlanId === undefined ? {} : { ratePlanId: terms.ratePlanId }),
      }),
    REFUSALS,
  )
  return { reservation: reservationViewOf(answer), ...(answer.movedFromRoom === null ? {} : { movedFromRoom: answer.movedFromRoom }) }
}

/**
 * Corrects the guest of a reservation, or its note: only what is given. An
 * empty e-mail, phone or note clears it. The number of adults and children
 * is what the tourist tax of anyone not yet entered as a guest is worked out
 * from. The note is the server's `requests`.
 */
export async function correctHotelReservationGuest(
  unitId: string,
  reservationId: string,
  fields: { guestName?: string; guestEmail?: string; guestPhone?: string; adults?: number; children?: number; note?: string },
): Promise<HotelReservationView> {
  const body = {
    ...(fields.guestName === undefined ? {} : { guestName: fields.guestName }),
    ...(fields.guestEmail === undefined ? {} : { guestEmail: fields.guestEmail === '' ? null : fields.guestEmail }),
    ...(fields.guestPhone === undefined ? {} : { guestPhone: fields.guestPhone === '' ? null : fields.guestPhone }),
    ...(fields.adults === undefined ? {} : { adults: fields.adults }),
    ...(fields.children === undefined ? {} : { children: fields.children }),
    ...(fields.note === undefined ? {} : { requests: fields.note === '' ? null : fields.note }),
  }
  return reservationViewOf(await withSentences(() => apiPatch<ReservationResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}`, body), REFUSALS))
}

export const changeReservationRoom = async (unitId: string, reservationId: string, roomId: string): Promise<HotelReservationView> =>
  reservationViewOf(
    await withSentences(() => apiPost<ReservationResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/room`, { roomId }), REFUSALS),
  )

const reservationAction = <Answer>(unitId: string, reservationId: string, action: string, body: Record<string, unknown>): Promise<Answer> =>
  withSentences(() => apiPost<Answer>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/${action}`, body), REFUSALS)
const roomAction = <Answer>(unitId: string, roomId: string, action: string, body: Record<string, unknown> = {}): Promise<Answer> =>
  withSentences(() => apiPost<Answer>(`${accommodation(unitId)}/rooms/${encodeURIComponent(roomId)}/${action}`, body), REFUSALS)

/**
 * Checks a guest in: the reservation becomes in-house, in the room it holds
 * or in another ready room of its type. No identity document is recorded and
 * nobody is told; guest registration is not built yet.
 */
export async function checkInGuest(unitId: string, reservationId: string, options: { roomId?: string; note?: string } = {}): Promise<HotelReservationView> {
  const note = options.note?.trim()
  return reservationViewOf(await reservationAction<ReservationResponse>(unitId, reservationId, 'check-in', { ...(options.roomId ? { roomId: options.roomId } : {}), ...(note ? { note } : {}) }))
}

/**
 * Checks a guest out without taking a payment: the stay is closed and the
 * room is dirty. A stay with something to pay is refused unless
 * `unpaidReason` says why the guest leaves without paying (a company's stay,
 * a dispute); it then stays listed among the unpaid stays. A stay that is
 * paid at the desk ends with `payGuestBill`.
 */
export async function checkOutGuest(unitId: string, reservationId: string, options: { note?: string; unpaidReason?: string } = {}): Promise<HotelReservationView> {
  const note = options.note?.trim()
  const unpaidReason = options.unpaidReason?.trim()
  return reservationViewOf(
    await reservationAction<ReservationResponse>(unitId, reservationId, 'check-out', { ...(note ? { note } : {}), ...(unpaidReason ? { unpaidReason } : {}) }),
  )
}

/**
 * Takes a room out of order. Every reservation that holds it is moved to
 * another room of its type, and `moved` says where; if one cannot be moved
 * the server changes nothing and the refusal names it.
 */
export async function setRoomOutOfOrder(unitId: string, roomId: string, options: { reason: string }): Promise<{ room: RoomView; moved: { reservationId: string; code: string; toRoomNumber: string }[] }> {
  const answer = await roomAction<RoomOutOfOrderResponse>(unitId, roomId, 'out-of-order', { reason: options.reason.trim() })
  // The server read the room for its own today; a room that has just gone out of order has nobody due into it.
  return { room: roomViewOf(answer.room, new Date()), moved: answer.moved }
}

/** Puts a room back in service: it needs a clean before a guest can have it. */
export const returnRoomToService = async (unitId: string, roomId: string): Promise<RoomView> => roomViewOf(await roomAction<RoomBoardEntryResponse>(unitId, roomId, 'return-to-service'), new Date())

/**
 * Says that a room has been cleaned, so that a guest can be checked in to it.
 * Housekeeping will do this when it is built; until then the reception does.
 */
export const markRoomClean = async (unitId: string, roomId: string): Promise<RoomView> =>
  roomViewOf(await roomAction<RoomBoardEntryResponse>(unitId, roomId, 'housekeeping-status', { status: 'clean' }), new Date())

/** What the screens call each department of a bill. */
const DEPARTMENT: Record<BillDepartmentResponse, string> = {
  room: 'Room',
  'tourist-tax': 'Tourist tax',
  minibar: 'Minibar',
  restaurant: 'Restaurant',
  bar: 'Bar',
  laundry: 'Laundry',
  other: 'Other',
}
/** The screens' word for a department of a bill, for the files of this folder that name one. */
export const billDepartmentLabel = (department: BillDepartmentResponse): string => DEPARTMENT[department]
const BILL_LABELS: Record<BillNumber, string> = { 1: 'Bill A', 2: 'Bill B' }
const cents = (amount: number): number => amount / 100

export type BillNumber = 1 | 2
/** A department a charge can be added under: what is sent, and what is shown. */
export type ChargeDepartmentOption = { value: string; label: string }

/** How a bill can be paid at the desk. A payment by bank transfer is an e-invoice to a company, which is not built. */
export type PaymentMethod = 'card' | 'cash'

/**
 * A stay's bill, in the shape the screen was built for. Amounts are in whole
 * currency units **with VAT in them**, where the original's were net.
 *
 * The bill is not an invoice. **A payment is one**: `payments` are the
 * receipts of the till the bills of this stay were paid with (ADR 0025).
 * There are no deposits and no part payments, so a bill's balance is all of
 * it or nothing. A payment that was cancelled stays in the list, marked: its
 * bill is open again, or has a newer payment.
 */
export interface GuestBillView {
  reservation: HotelReservationView
  /** The currency every amount of the bill is in. */
  currency: string
  /** How many room nights are on it. */
  nights: number
  lines: {
    /** The line's key on the server: what is sent to move it to the other bill. */
    id: string
    date: Date
    department: string
    description: string
    amount: number
    bill: BillNumber
    /** Set for a charge added by hand that is still on the bill: it can be taken off. */
    chargeId?: string
    /** A charge that was taken off, or the line that took it off: shown, and not counted twice. */
    struck: boolean
    /** A line that took a charge off stays with its charge and cannot be moved. */
    movable: boolean
    /** For such a line: the `id` of the charge it took off, whose bill it is on. */
    followsId?: string
  }[]
  /** Everything on the bill: room nights, tourist tax and extras. */
  charges: number
  /** Of that, the tourist tax: not revenue of the hotel, and no VAT on it. */
  touristTax: number
  /** What the invoices come to, and what is still to pay. */
  paid: number
  balance: number
  /** Every invoice of the stay, oldest first: one that stands for each bill that is paid, and those that were cancelled. */
  payments: StayPaymentView[]
  /** One entry while the bill is whole, two once it has been split. */
  bills: {
    bill: BillNumber
    label: string
    charges: number
    paid: number
    balance: number
    /** Paid: it has its invoice, and nothing on it can be changed any more. */
    invoiced: boolean
    touristTax: number
    /** The rest by rate, in percent: what it comes to, and the VAT and consumption tax in it. */
    taxes: { vatPct: number; consumptionTaxPct: number; gross: number; net: number; vat: number; consumptionTax: number }[]
  }[]
  byDepartment: { department: string; amount: number }[]
  chargeableDepartments: ChargeDepartmentOption[]
}

/** A bill that was paid: the receipt of the till that is its invoice. */
export interface StayPaymentView {
  id: string
  bill: BillNumber
  method: PaymentMethod
  amount: number
  at: Date
  receiptId: string
  /** As printed: number/premises/register. */
  receiptNumber: string
  /** Set when the invoice was cancelled: when, why, and the receipt that took it back. */
  cancelled?: { at: Date; reason: string; receiptId: string; receiptNumber: string }
}

const paymentViewOf = (invoice: StayInvoiceResponse): StayPaymentView => ({
  id: invoice.id,
  bill: invoice.bill,
  method: invoice.paymentMethod,
  amount: cents(invoice.total),
  at: new Date(invoice.issuedAt),
  receiptId: invoice.receiptId,
  receiptNumber: invoice.receiptNumber,
  ...(invoice.cancellation === null
    ? {}
    : { cancelled: { at: new Date(invoice.cancellation.at), reason: invoice.cancellation.reason, receiptId: invoice.cancellation.receiptId, receiptNumber: invoice.cancellation.receiptNumber } }),
})

/** The bases on which a guest pays no tourist tax, in words; the keys are the server's (apps/api, ADR 0027). */
const TAX_EXEMPTION_WORDS: Readonly<Record<string, string>> = {
  disability: 'Disability of 70 % or more',
  'disability-companion': 'Companion of a person with a disability',
  work: 'Staying for work',
  'school-trip': 'School trip approved by the school',
  'social-care': 'Placed by social care',
  student: 'Pupil or student studying here',
  'local-resident': 'Lives in this town',
}

/** The bases on which nobody pays, as briefly as a bill's line can hold them; the keys are the server's. */
const EXEMPTION_SHORT: Readonly<Record<string, string>> = {
  'child-under-12': 'under 12',
  disability: 'disability',
  'disability-companion': 'companion',
  work: 'work',
  'school-trip': 'school trip',
  'social-care': 'social care',
  student: 'student',
  'local-resident': 'lives here',
}

/**
 * "Tourist tax: 1 full, 1 half, 1 exempt (work)". Short, because it is a
 * line of a table with the amount beside it; the invoice names each basis
 * in full. A line nobody is exempt on and nobody pays half on says how many
 * people pay: "Tourist tax, 2 people".
 */
function touristTaxDescription(tax: GuestBillResponse['lines'][number]['touristTax']): string {
  if (tax === null) return 'Tourist tax'
  const full = tax.parts.filter((part) => !part.reduced).reduce((sum, part) => sum + part.persons, 0)
  const half = tax.parts.filter((part) => part.reduced).reduce((sum, part) => sum + part.persons, 0)
  if (half === 0 && tax.exempt.length === 0) return `Tourist tax, ${full} ${full === 1 ? 'person' : 'people'}`
  const exempt = tax.exempt.map((entry) => `${entry.persons} exempt (${EXEMPTION_SHORT[entry.basis] ?? entry.basis})`)
  return `Tourist tax: ${[...(full > 0 ? [`${full} full`] : []), ...(half > 0 ? [`${half} half`] : []), ...exempt].join(', ')}`
}

/** From the API's bill to the view the screen reads. Exported for its test. */
export function guestBillViewOf(bill: GuestBillResponse): GuestBillView {
  const reservation = reservationViewOf(bill.reservation)
  const describe = (line: GuestBillResponse['lines'][number]): string => {
    if (line.kind === 'night') return `Room night, ${reservation.roomTypeName}`
    if (line.kind === 'tourist-tax') return touristTaxDescription(line.touristTax)
    if (line.kind === 'removal') return `Taken off: ${line.description ?? ''}${line.reason ? ` (${line.reason})` : ''}`
    return line.description ?? ''
  }
  return {
    reservation,
    currency: bill.currency,
    nights: bill.nights,
    lines: bill.lines.map((line) => ({
      id: line.key,
      date: fromWire(line.date),
      department: DEPARTMENT[line.department],
      description: describe(line),
      amount: cents(line.amount),
      bill: line.bill,
      ...(line.kind === 'charge' && !line.removed && line.chargeId !== null ? { chargeId: line.chargeId } : {}),
      struck: line.removed || line.kind === 'removal',
      movable: line.kind !== 'removal',
      ...(line.kind === 'removal' && line.removesChargeId !== null ? { followsId: `charge:${line.removesChargeId.toLowerCase()}` } : {}),
    })),
    charges: cents(bill.total),
    touristTax: cents(bill.touristTax),
    paid: cents(bill.paid),
    balance: cents(bill.balance),
    payments: [...bill.invoices, ...bill.cancelledInvoices].map(paymentViewOf).sort((a, b) => a.at.getTime() - b.at.getTime()),
    bills: bill.bills.map((part) => ({
      bill: part.bill,
      label: BILL_LABELS[part.bill],
      charges: cents(part.total),
      paid: cents(part.paid),
      balance: cents(part.balance),
      invoiced: part.invoice !== null,
      touristTax: cents(part.touristTax),
      taxes: part.taxes.map((tax) => ({
        vatPct: tax.vatRateBp / 100,
        consumptionTaxPct: tax.consumptionTaxRateBp / 100,
        gross: cents(tax.gross),
        net: cents(tax.net),
        vat: cents(tax.vat),
        consumptionTax: cents(tax.consumptionTax),
      })),
    })),
    byDepartment: bill.byDepartment.map((row) => ({ department: DEPARTMENT[row.department], amount: cents(row.amount) })),
    chargeableDepartments: bill.chargeableDepartments.map((department) => ({ value: department, label: DEPARTMENT[department] })),
  }
}

const billPath = (unitId: string, reservationId: string) => `${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/bill`

/**
 * What a stay pays if it ends now: for a guest in the house the nights stayed,
 * without tonight. What check-out and the payment form show, because it is
 * what a payment takes. The same as `getGuestBill` for a stay that has ended.
 */
export const getBillToPay = async (unitId: string, reservationId: string): Promise<GuestBillView> =>
  guestBillViewOf(await withSentences(() => apiGet<GuestBillResponse>(`${billPath(unitId, reservationId)}?leavingNow=true`), REFUSALS))

/** A stay's bill, worked out by the server as it stands now: for a guest in the house tonight is on it. */
export const getGuestBill = async (unitId: string, reservationId: string): Promise<GuestBillView> =>
  guestBillViewOf(await withSentences(() => apiGet<GuestBillResponse>(billPath(unitId, reservationId)), REFUSALS))

/**
 * Adds a charge to a guest's bill. The amount is what the guest pays, VAT
 * included, as it was typed; it is sent in cents and the server adds nothing
 * to it. Which tax it carries is the department's, set for the property.
 */
export async function addBillCharge(
  unitId: string,
  reservationId: string,
  charge: { clientRequestId: string; department: string; description: string; amount: number; bill?: BillNumber },
): Promise<GuestBillView> {
  const body = {
    clientRequestId: charge.clientRequestId,
    department: charge.department,
    description: charge.description.trim(),
    amount: Math.round(charge.amount * 100),
    ...(charge.bill === 2 ? { bill: 2 } : {}),
  }
  return guestBillViewOf(await withSentences(() => apiPost<GuestBillResponse>(`${billPath(unitId, reservationId)}/charges`, body), REFUSALS))
}

/** Takes a charge off a bill. Nothing is deleted: a second line with the reason cancels it, and both stay. */
export const removeBillCharge = async (unitId: string, reservationId: string, chargeId: string, reason: string): Promise<GuestBillView> =>
  guestBillViewOf(
    await withSentences(() => apiPost<GuestBillResponse>(`${billPath(unitId, reservationId)}/charges/${encodeURIComponent(chargeId)}/remove`, { reason: reason.trim() }), REFUSALS),
  )

/** Splits a bill: moves lines to the second bill of the stay, or back to the first. All of them or none. */
export const moveBillLines = async (unitId: string, reservationId: string, lineIds: string[], bill: BillNumber): Promise<GuestBillView> =>
  guestBillViewOf(await withSentences(() => apiPost<GuestBillResponse>(`${billPath(unitId, reservationId)}/split`, { lines: lineIds, bill }), REFUSALS))

/**
 * The bill does not come to what the guest was told: a minibar was recorded
 * meanwhile, or a charge was taken off. Nothing was taken; `total` is what it comes to.
 */
export class BillChangedError extends ActionError {
  readonly total: number
  constructor(total: number) {
    super(`The bill comes to ${total.toFixed(2)} EUR now. Nothing was taken. Tell the guest, then take the payment.`)
    this.name = 'BillChangedError'
    this.total = total
  }
}

/**
 * Takes the payment of one of a stay's bills, whole, in cash or by card. The
 * till issues the invoice at the reception's register, a guest who is still
 * in the house is checked out, and the invoice is recorded: together or not
 * at all. **No amount is sent**: what is paid is what the server works the
 * bill out to.
 *
 * Who takes it is the person logged in at the desk (`logInAtDesk`); the
 * invoice carries their name. `clientRequestId` is one id for every attempt
 * to send this payment, so that a second tap takes no second payment.
 */
export async function payGuestBill(
  unitId: string,
  reservationId: string,
  payment: { clientRequestId: string; bill: BillNumber; method: PaymentMethod; registerId: string; expected: number; buyer?: InvoiceBuyer },
): Promise<{ bill: GuestBillView; payment: StayPaymentView }> {
  const body = {
    clientRequestId: payment.clientRequestId,
    bill: payment.bill,
    paymentMethod: payment.method,
    tillRegisterId: payment.registerId,
    // What the guest was told. The server compares it and works out what is paid itself.
    expectedTotal: Math.round(payment.expected * 100),
    // The server trims the words and takes the OIB with the spaces or the "HR" people type around it.
    ...(payment.buyer ? { buyer: { name: payment.buyer.name, address: payment.buyer.address, oib: payment.buyer.oib } } : {}),
  }
  const answer = await withSentences(() => asDeskOperator(unitId, (headers) => apiPost<GuestBillResponse>(`${billPath(unitId, reservationId)}/pay`, body, headers)), REFUSALS).catch((error: unknown) => {
    const total = error instanceof ApiError && error.code === 'BillChanged' ? (error.payload as { total?: { amount?: unknown } }).total?.amount : undefined
    throw typeof total === 'number' ? new BillChangedError(total / 100) : error
  })
  if (!answer.invoice) throw new Error('The server took the payment and did not say which invoice it made.')
  return { bill: guestBillViewOf(answer), payment: paymentViewOf(answer.invoice) }
}

/**
 * Cancels an invoice of a stay. The till issues the receipt that takes it
 * back, on the register that issued it, by the person logged in at the desk;
 * the invoice itself is never changed. The bill is then open again, to be
 * corrected and paid anew, and the stay is listed as unpaid meanwhile.
 * `clientRequestId` is one id for every attempt to send this cancellation.
 */
export async function cancelStayInvoice(
  unitId: string,
  reservationId: string,
  invoiceId: string,
  cancellation: { clientRequestId: string; reason: string },
): Promise<{ bill: GuestBillView; payment: StayPaymentView }> {
  const body = { clientRequestId: cancellation.clientRequestId, reason: cancellation.reason.trim() }
  const answer = await withSentences(
    () => asDeskOperator(unitId, (headers) => apiPost<GuestBillResponse>(`${billPath(unitId, reservationId)}/invoices/${encodeURIComponent(invoiceId)}/cancel`, body, headers)),
    REFUSALS,
  )
  if (!answer.invoice) throw new Error('The server cancelled the invoice and did not say which.')
  return { bill: guestBillViewOf(answer), payment: paymentViewOf(answer.invoice) }
}

/** A stay that has ended with something still to invoice. */
export interface UnpaidStayView {
  reservation: HotelReservationView
  /** What its unpaid bills come to, with VAT. */
  owed: number
  /** "Bill A", "Bill B": the ones still to pay. */
  bills: string[]
  leftAt: Date
  /** What the reception said when the guest left without paying, or when an invoice was cancelled. Absent when one of two bills was paid and the other was not, or a charge came after the stay. */
  reason?: string
  /** The number of the invoice whose cancellation opened the bill again. */
  cancelledInvoice?: string
}

/** The stays that ended with something still to invoice, the first to leave at the top. */
export const listUnpaidStays = async (unitId: string): Promise<UnpaidStayView[]> =>
  (await apiGet<UnpaidStaysResponse>(`${accommodation(unitId)}/unpaid-stays`)).stays.map((stay) => ({
    reservation: reservationViewOf(stay.reservation),
    owed: cents(stay.owed),
    bills: stay.bills.map((bill) => BILL_LABELS[bill]),
    leftAt: new Date(stay.leftAt),
    ...(stay.reason === null ? {} : { reason: stay.reason }),
    ...(stay.cancelledInvoice === null ? {} : { cancelledInvoice: stay.cancelledInvoice }),
  }))

/** An invoice as the till holds it: the receipt a bill was paid with. */
export interface StayInvoiceView {
  receiptNumber: string
  issuedAt: Date
  /** Who issued it. */
  operatorName: string
  method: PaymentMethod
  /** `passThrough`: a line that is no base for VAT and no revenue of the hotel's, such as the tourist tax. */
  lines: { id: number; description: string; quantity: number; unitPrice: number; amount: number; passThrough: boolean }[]
  total: number
  currency: string
  /** By rate, in percent: what it comes to, the base without tax, and the VAT and consumption tax in it. */
  taxes: { vatPct: number; consumptionTaxPct: number; gross: number; net: number; vat: number; consumptionTax: number }[]
  /**
   * Who issued it, as the printed page says it: the company with its OIB, and the premises with their address
   * in the lines a letter would have. As the company's records are now: nothing of it is stored with the receipt.
   */
  issuer: { name: string; oib: string; premises: { code: string; name: string; address: string[] } }
  /** The company the invoice is made out to, as stored with it. Absent on a guest's own invoice. */
  buyer?: InvoiceBuyer
  /** Set on the receipt that takes an invoice back: the invoice it cancels, and why. */
  cancels?: { receiptNumber: string; reason: string }
  /** Of the total: the tourist tax, which is not the hotel's revenue and carries no VAT. */
  touristTax: number
  /** The tax authority's identifier of the receipt, and the issuer's code. */
  jir?: string
  zki?: string
  /** The sentence that must be shown with a receipt no tax authority has seen, in the server's words. */
  notice?: string
}

/**
 * The company an invoice is made out to: its name, its address in one line, and its OIB. Typed at the desk
 * with the payment and stored with the receipt; nothing else keeps it. A sole trader's OIB is the person's
 * own, so it is shown where the invoice is and nowhere else.
 */
export interface InvoiceBuyer {
  name: string
  address: string
  oib: string
}

/** From the till's receipt to the view the invoice dialog reads. Exported for its test. */
export function stayInvoiceViewOf(receipt: TillReceiptResponse): StayInvoiceView {
  return {
    receiptNumber: receipt.receiptNumber,
    issuedAt: new Date(receipt.issuedAt),
    operatorName: receipt.operatorName,
    method: receipt.paymentMethod,
    lines: receipt.lines.map((line) => ({ id: line.lineNumber, description: line.articleName, quantity: line.quantity, unitPrice: cents(line.unitPrice), amount: cents(line.lineTotal), passThrough: line.passThrough })),
    total: cents(receipt.total),
    currency: receipt.currency,
    taxes: receipt.taxes.map((tax) => ({
      vatPct: tax.vatRateBp / 100,
      consumptionTaxPct: tax.consumptionTaxRateBp / 100,
      gross: cents(tax.gross),
      net: cents(tax.net),
      vat: cents(tax.vat),
      consumptionTax: cents(tax.consumptionTax),
    })),
    issuer: {
      name: receipt.issuer.name,
      oib: receipt.issuer.oib,
      premises: {
        code: receipt.issuer.premises.code,
        name: receipt.issuer.premises.name,
        // "Trg 1" / "10000 Zagreb" / "HR", as an address is written on paper.
        address: [receipt.issuer.premises.address.street, `${receipt.issuer.premises.address.postalCode} ${receipt.issuer.premises.address.city}`, receipt.issuer.premises.address.country],
      },
    },
    ...(receipt.buyer ? { buyer: { name: receipt.buyer.name, address: receipt.buyer.address, oib: receipt.buyer.oib } } : {}),
    ...(receipt.kind === 'cancellation' && receipt.cancels ? { cancels: { receiptNumber: receipt.cancels.receiptNumber, reason: receipt.cancellationReason ?? '' } } : {}),
    touristTax: cents(receipt.totalPassThrough),
    ...(receipt.fiscal.jir === null ? {} : { jir: receipt.fiscal.jir }),
    ...(receipt.fiscal.zki === null ? {} : { zki: receipt.fiscal.zki }),
    ...(receipt.fiscal.notice === null ? {} : { notice: receipt.fiscal.notice }),
  }
}

/** The invoice a bill was paid with, read from the till that issued it. */
export const getStayInvoice = async (unitId: string, receiptId: string): Promise<StayInvoiceView> =>
  stayInvoiceViewOf(await apiGet<TillReceiptResponse>(`/v1/business-units/${encodeURIComponent(unitId)}/till/receipts/${encodeURIComponent(receiptId)}`))

/**
 * A room on the housekeeping list, in the shape the screen was built for,
 * without what nothing records yet: no checklist, no room standard and no
 * consumables used, and every clean is a departure clean.
 */
export interface HousekeepingTaskView {
  id: string
  roomId: string
  roomNumber: string
  floor: number
  roomTypeName: string
  roomStatus: RoomStatus
  type: 'checkout'
  status: 'pending' | 'in-progress' | 'done' | 'inspected'
  /** A guest is due into the room today, or was due earlier and has not come. */
  priority: boolean
  assigneeId?: string
  assigneeName?: string
  startedAt?: Date
  completedAt?: Date
  inspectedAt?: Date
  /** Something the clean found. */
  issue?: string
}

/** Someone who works at the property, with their rooms of today. The server holds no job titles. */
export interface HousekeepingStaffView {
  id: string
  name: string
  /** Rooms still to clean. */
  open: number
  /** Rooms finished today. */
  finished: number
}

export interface HousekeepingBoardView {
  /** The property's own date. */
  date: Date
  tasks: HousekeepingTaskView[]
  staff: HousekeepingStaffView[]
}

function housekeepingTaskViewOf(task: HousekeepingTaskResponse): HousekeepingTaskView {
  return {
    id: task.id,
    roomId: task.roomId,
    roomNumber: task.roomNumber,
    floor: task.floor,
    roomTypeName: task.roomTypeName,
    roomStatus: task.roomStatus,
    type: task.kind,
    status: task.status,
    priority: task.priority,
    ...(task.assigneeStaffMemberId === null ? {} : { assigneeId: task.assigneeStaffMemberId }),
    ...(task.assigneeName === null ? {} : { assigneeName: task.assigneeName }),
    ...(task.startedAt === null ? {} : { startedAt: new Date(task.startedAt) }),
    ...(task.completedAt === null ? {} : { completedAt: new Date(task.completedAt) }),
    ...(task.inspectedAt === null ? {} : { inspectedAt: new Date(task.inspectedAt) }),
    ...(task.issue === null ? {} : { issue: task.issue }),
  }
}

/** From the API's board to the view the screen reads. Exported for its test. */
export function housekeepingBoardViewOf(board: HousekeepingBoardResponse): HousekeepingBoardView {
  return { date: fromWire(board.today), tasks: board.tasks.map(housekeepingTaskViewOf), staff: board.staff }
}

/**
 * The housekeeping board: the rooms still to clean, those finished or
 * inspected today, those that still wait for an inspection, and the
 * property's staff with their rooms.
 */
export const getHousekeepingBoard = async (unitId: string): Promise<HousekeepingBoardView> =>
  housekeepingBoardViewOf(await apiGet<HousekeepingBoardResponse>(`${accommodation(unitId)}/housekeeping`))

const taskAction = async (unitId: string, taskId: string, action: string, body: Record<string, unknown> = {}): Promise<HousekeepingTaskView> =>
  housekeepingTaskViewOf(
    await withSentences(() => apiPost<HousekeepingTaskResponse>(`${accommodation(unitId)}/housekeeping/tasks/${encodeURIComponent(taskId)}/${action}`, body), REFUSALS),
  )

/** Gives a room to clean to someone who works at the property, or with `null` to nobody. */
export const assignHousekeepingTask = (unitId: string, taskId: string, staffMemberId: string | null): Promise<HousekeepingTaskView> =>
  taskAction(unitId, taskId, 'assign', { staffMemberId })

/** Says that a clean has begun. */
export const startHousekeepingTask = (unitId: string, taskId: string): Promise<HousekeepingTaskView> => taskAction(unitId, taskId, 'start')

/** Says that a room has been cleaned: it is ready for a guest. `issue` is something the clean found. */
export const completeHousekeepingTask = (unitId: string, taskId: string, issue?: string): Promise<HousekeepingTaskView> =>
  taskAction(unitId, taskId, 'complete', issue?.trim() ? { issue: issue.trim() } : {})

/** Says that a cleaned room has been looked at. */
export const inspectHousekeepingTask = (unitId: string, taskId: string): Promise<HousekeepingTaskView> => taskAction(unitId, taskId, 'inspect')

/** A room attendant's own rooms ("My rooms"): those given to the staff member the signed-in user is. */
export interface MyRoomsView {
  /** The property's own date. */
  date: Date
  /** Who the signed-in user is here, or null: their sign-in is linked to no staff member of this property. */
  staffMember: { id: string; name: string } | null
  /** Still to clean, then finished today. */
  tasks: HousekeepingTaskView[]
}

const myRoomsPath = (unitId: string) => `${accommodation(unitId)}/housekeeping/mine`

/** The rooms given to the signed-in user, as a staff member of the property (ADR 0026, decision 17). */
export async function getMyRooms(unitId: string): Promise<MyRoomsView> {
  const answer = await apiGet<MyHousekeepingResponse>(myRoomsPath(unitId))
  return { date: fromWire(answer.today), staffMember: answer.staffMember, tasks: answer.tasks.map(housekeepingTaskViewOf) }
}

const MY_ROOM_REFUSALS = {
  ...REFUSALS,
  not_linked_to_staff: 'Your sign-in is not linked to a staff member of this property. Ask an owner to link you under Administration, Users and roles.',
  housekeeping_task_not_found: 'That room is no longer on your list. It may have been given to someone else.',
} as const

const myRoomAction = async (unitId: string, taskId: string, action: 'start' | 'complete', body: Record<string, unknown> = {}): Promise<HousekeepingTaskView> =>
  housekeepingTaskViewOf(await withSentences(() => apiPost<HousekeepingTaskResponse>(`${myRoomsPath(unitId)}/${encodeURIComponent(taskId)}/${action}`, body), MY_ROOM_REFUSALS))

/** Starts cleaning one of one's own rooms. */
export const startMyRoom = (unitId: string, taskId: string): Promise<HousekeepingTaskView> => myRoomAction(unitId, taskId, 'start')

/** Says one of one's own rooms is cleaned. `issue` is something the clean found. */
export const completeMyRoom = (unitId: string, taskId: string, issue?: string): Promise<HousekeepingTaskView> =>
  myRoomAction(unitId, taskId, 'complete', issue?.trim() ? { issue: issue.trim() } : {})

/* ---------- The guests of a stay (apps/api, ADR 0027) ---------- */

/** What a document is called here; the keys are the server's. */
export const DOCUMENT_TYPE_LABELS: Readonly<Record<string, string>> = { 'identity-card': 'Identity card', passport: 'Passport', other: 'Another identity document' }

/** The bases on which a guest pays no tourist tax, as the reception reads them; the keys are the server's. */
export const TAX_EXEMPTION_LABELS = TAX_EXEMPTION_WORDS

export interface StayGuestView {
  id: string
  givenName: string
  surname: string
  /** "Ana Kovač". */
  name: string
  sex: 'female' | 'male'
  dateOfBirth: Date
  countryOfBirth: string
  cityOfBirth: string
  citizenship: string
  countryOfResidence: string
  cityOfResidence: string
  residenceAddress?: string
  documentType: string
  /** Absent once it has been erased. */
  documentNumber?: string
  taxExemption?: string
  /** Where the report of the arrival and of the departure stand, and why one is held up. */
  arrivalReport: GuestReportView
  departureReport: GuestReportView
  /** Its reports were answered by the simulator, which reports to nobody. False until a report was made. */
  simulated: boolean
}

export interface GuestReportView {
  status: 'not-due' | 'pending' | 'accepted'
  attempts: number
  error?: string
}

export interface StayGuestsView {
  guests: StayGuestView[]
  expected: number
  missing: number
}

/** What a guest is entered with. Dates are calendar dates; countries the three-letter codes of the options. */
export interface StayGuestInput {
  givenName: string
  surname: string
  sex: string
  dateOfBirth: Date
  countryOfBirth: string
  cityOfBirth: string
  citizenship: string
  countryOfResidence: string
  cityOfResidence: string
  residenceAddress: string | null
  documentType: string
  documentNumber: string
  taxExemption: string | null
}

const guestViewOf = (guest: StayGuestResponse): StayGuestView => ({
  id: guest.id,
  givenName: guest.givenName,
  surname: guest.surname,
  name: `${guest.givenName} ${guest.surname}`,
  sex: guest.sex,
  dateOfBirth: fromWire(guest.dateOfBirth),
  countryOfBirth: guest.countryOfBirth,
  cityOfBirth: guest.cityOfBirth,
  citizenship: guest.citizenship,
  countryOfResidence: guest.countryOfResidence,
  cityOfResidence: guest.cityOfResidence,
  ...(guest.residenceAddress === null ? {} : { residenceAddress: guest.residenceAddress }),
  documentType: guest.documentType,
  ...(guest.documentNumber === null ? {} : { documentNumber: guest.documentNumber }),
  ...(guest.taxExemption === null ? {} : { taxExemption: guest.taxExemption }),
  arrivalReport: reportViewOf(guest.reports.arrival),
  departureReport: reportViewOf(guest.reports.departure),
  simulated: guest.reports.mode === 'simulated',
})

const reportViewOf = (report: GuestReportResponse): GuestReportView => ({ status: report.status, attempts: report.attempts, ...(report.error === null ? {} : { error: report.error }) })

/** Send what is pending for a stay's guests again. Safe to repeat. */
export const reportStayGuests = async (unitId: string, reservationId: string): Promise<StayGuestsView> =>
  stayGuestsViewOf(await apiPost<StayGuestsResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/guests/report`, {}))

export const stayGuestsViewOf = (answer: StayGuestsResponse): StayGuestsView => ({ guests: answer.guests.map(guestViewOf), expected: answer.expected, missing: answer.missing })

const guestBodyOf = (guest: StayGuestInput) => ({ ...guest, dateOfBirth: format(guest.dateOfBirth, DAY) })

/** Why a guest's field is refused, in words. The server says which field and why, never what was typed. */
const GUEST_FIELD_LABELS: Readonly<Record<string, string>> = {
  givenName: 'The given name',
  surname: 'The surname',
  dateOfBirth: 'The date of birth',
  countryOfBirth: 'The country of birth',
  cityOfBirth: 'The town of birth',
  citizenship: 'The citizenship',
  countryOfResidence: 'The country of residence',
  cityOfResidence: 'The town of residence',
  residenceAddress: 'The address',
  documentNumber: 'The document number',
}
const GUEST_FIELD_REASONS: Readonly<Record<string, string>> = {
  empty_or_untrimmed: 'is missing',
  too_long: 'is too long',
  unknown_country: 'is not a country in the list',
  in_the_future: 'is after today',
  too_long_ago: 'is too long ago to be right',
}

const GUEST_REFUSALS = {
  InvalidGuest: (answer: Record<string, unknown>) => `${GUEST_FIELD_LABELS[String(answer.field)] ?? 'One of the fields'} ${GUEST_FIELD_REASONS[String(answer.reason)] ?? 'cannot be right'}.`,
  invalid_body: 'One of the fields is missing or is not written as it should be.',
  GuestAlreadyOnStay: 'A guest with this document is already on this stay.',
  StayIsFull: 'This stay has as many guests as a room can sleep.',
  GuestsNotAllowed: 'This reservation was cancelled or its guest never came: nobody stays on it.',
  DocumentNumberErased: 'The document number was erased after the departure was reported and cannot be written again.',
  GuestAlreadyReported: 'This guest has been reported and cannot be taken off.',
  stay_guest_not_found: 'That guest is no longer on this stay.',
  reservation_not_found: 'That reservation is no longer there.',
} as const

/** The guests entered on a stay, with how many people it expects. */
export const listStayGuests = async (unitId: string, reservationId: string): Promise<StayGuestsView> =>
  stayGuestsViewOf(await apiGet<StayGuestsResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/guests`))

/** Enter a person on a stay, as read from their identity document. */
export const addStayGuest = (unitId: string, reservationId: string, guest: StayGuestInput): Promise<StayGuestsView> =>
  withSentences(() => apiPost<StayGuestsResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/guests`, guestBodyOf(guest)), GUEST_REFUSALS).then(stayGuestsViewOf)

/** Correct a guest. Everything is sent again but a document number that was erased, which the server no longer takes. */
export const updateStayGuest = (unitId: string, reservationId: string, guestId: string, guest: StayGuestInput, numberErased: boolean): Promise<StayGuestsView> => {
  const { documentNumber, ...rest } = guestBodyOf(guest)
  return withSentences(
    () => apiPatch<StayGuestsResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/guests/${encodeURIComponent(guestId)}`, numberErased ? rest : { ...rest, documentNumber }),
    GUEST_REFUSALS,
  ).then(stayGuestsViewOf)
}

/** Take a guest off a stay: someone entered by mistake. */
export const removeStayGuest = (unitId: string, reservationId: string, guestId: string): Promise<StayGuestsView> =>
  withSentences(() => apiPost<StayGuestsResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/guests/${encodeURIComponent(guestId)}/remove`, {}), GUEST_REFUSALS).then(stayGuestsViewOf)

export interface GuestOptionsView {
  /** Every country by name, Croatia first. `code` is what is stored. */
  countries: { code: string; name: string }[]
  documentTypes: { value: string; label: string }[]
  taxExemptions: { value: string; label: string }[]
}

/** The names of the countries in the reader's language; the server knows them by code only. */
export function guestOptionsViewOf(answer: GuestOptionsResponse): GuestOptionsView {
  const names = new Intl.DisplayNames(['en'], { type: 'region' })
  const countries = answer.countries.map((country) => ({ code: country.code, name: names.of(country.alpha2) ?? country.code })).sort((a, b) => a.name.localeCompare(b.name))
  // The country most guests of a Croatian hotel are from, and where the hotel is, comes first.
  const home = countries.filter((country) => country.code === 'HRV')
  return {
    countries: [...home, ...countries.filter((country) => country.code !== 'HRV')],
    documentTypes: answer.documentTypes.map((value) => ({ value, label: DOCUMENT_TYPE_LABELS[value] ?? value })),
    taxExemptions: answer.taxExemptions.map((value) => ({ value, label: TAX_EXEMPTION_LABELS[value] ?? value })),
  }
}

/** What a guest can be entered with. The same for every guest; read once per property. */
export const getGuestOptions = async (unitId: string): Promise<GuestOptionsView> => guestOptionsViewOf(await apiGet<GuestOptionsResponse>(`${accommodation(unitId)}/guest-options`))

/** A stay whose guests are not all entered. */
export interface StayToRegisterView {
  reservationId: string
  code: string
  guestName: string
  roomNumber: string
  /** Still in the house, or already gone. */
  inHouse: boolean
  checkedInAt?: Date
  expected: number
  entered: number
  missing: number
  /** Reports due and not accepted yet. */
  pendingReports: number
}

/** The stays in the house, and those that left in the last week, whose guests are not all entered. */
export const listStaysToRegister = async (unitId: string): Promise<StayToRegisterView[]> =>
  (await apiGet<StaysToRegisterResponse>(`${accommodation(unitId)}/stays-to-register`)).stays.map((stay) => ({
    reservationId: stay.reservationId,
    code: stay.code,
    guestName: stay.guestName,
    roomNumber: stay.roomNumber,
    inHouse: stay.status === 'in-house',
    ...(stay.checkedInAt === null ? {} : { checkedInAt: new Date(stay.checkedInAt) }),
    expected: stay.expected,
    entered: stay.entered,
    missing: stay.missing,
    pendingReports: stay.pendingReports,
  }))

/* ---------- The hotel's day, for its Today screen (apps/api, readHotelToday) ---------- */

/** One night in figures. Room revenue is without VAT, in whole currency units, or null when it cannot be said. */
export interface NightView {
  roomsSold: number
  available: number
  /** Rooms sold out of rooms available, 0 to 1; null when there were none to sell. */
  occupancy: number | null
  roomRevenue: number | null
  /** Room revenue per room sold; null without revenue or without a room sold. */
  adr: number | null
  /** Room revenue per room available. */
  revpar: number | null
}

export interface HotelTodayView {
  /** The property's own date. */
  date: Date
  tonight: NightView
  lastNight: NightView
  arrivals: { arrived: number; expected: number }
  departures: { departed: number; due: number }
  inHouse: { guests: number; rooms: number }
  roomsByStatus: { status: RoomStatus; count: number }[]
  housekeeping: { pending: number; inProgress: number; done: number; inspected: number; total: number; priority: number }
  calculatedAt: Date
}

/** From the API's night to the view: the ratios are worked out here, for display, from the server's totals. */
function nightViewOf(night: HotelTodayResponse['tonight']): NightView {
  const revenue = night.roomRevenue === null ? null : night.roomRevenue.amount / 100
  return {
    roomsSold: night.roomsSold,
    available: night.available,
    occupancy: night.available > 0 ? night.roomsSold / night.available : null,
    roomRevenue: revenue,
    adr: revenue !== null && night.roomsSold > 0 ? revenue / night.roomsSold : null,
    revpar: revenue !== null && night.available > 0 ? revenue / night.available : null,
  }
}

/** From the API's answer to the view. Exported for its test. */
export function hotelTodayViewOf(answer: HotelTodayResponse, calculatedAt: Date): HotelTodayView {
  return {
    date: fromWire(answer.today),
    tonight: nightViewOf(answer.tonight),
    lastNight: nightViewOf(answer.lastNight),
    arrivals: answer.arrivals,
    departures: answer.departures,
    inHouse: answer.inHouse,
    roomsByStatus: answer.roomsByStatus,
    housekeeping: answer.housekeeping,
    calculatedAt,
  }
}

/** The hotel's day: tonight and last night, the desk, the rooms and the cleaning. For whoever reads figures. */
export const getHotelToday = async (unitId: string): Promise<HotelTodayView> =>
  hotelTodayViewOf(await apiGet<HotelTodayResponse>(`${accommodation(unitId)}/today`), new Date())

/* ---------- The hotel's revenue, for its Revenue screen (apps/api, readHotelRevenue) ---------- */

/** Room nights and room revenue of some nights. Revenue is without VAT, in whole currency units, or null when it cannot be said. */
export interface RevenueTotalsView {
  roomsSold: number
  available: number
  roomRevenue: number | null
  occupancy: number | null
  adr: number | null
  revpar: number | null
}

export interface HotelRevenueView {
  /** Both ends included. Completed nights only. */
  period: { days: number; from: Date; to: Date; previousFrom: Date; previousTo: Date }
  days: (RevenueTotalsView & { date: Date })[]
  current: RevenueTotalsView
  previous: RevenueTotalsView
  /** The week that holds today and the seven after: what is on the books, and what was booked in the last seven days. */
  pace: { weekStart: Date; capacity: number; onBooks: number; occupancy: number | null; pickup: number; revenue: number | null }[]
  /** Reservations due to arrive in the period, by booking channel, most revenue first. */
  channels: { channel: string; reservations: number; roomNights: number; revenue: number | null; adr: number | null; share: number | null; lost: number | null }[]
  ratePlans: { id: string; name: string; includes: string; adjustPct: number; roomNights: number; adr: number | null; share: number | null }[]
  calculatedAt: Date
}

const unitsOf = (value: { amount: number } | null): number | null => (value === null ? null : value.amount / 100)
const ratioOf = (part: number | null, whole: number): number | null => (part === null || whole <= 0 ? null : part / whole)

function revenueTotalsOf(totals: HotelRevenueResponse['current']): RevenueTotalsView {
  // No stay is no revenue; revenue unknown is only where something was sold.
  const revenue = totals.roomRevenue === null && totals.roomsSold === 0 ? 0 : unitsOf(totals.roomRevenue)
  return {
    roomsSold: totals.roomsSold,
    available: totals.available,
    roomRevenue: revenue,
    occupancy: ratioOf(totals.roomsSold, totals.available),
    adr: ratioOf(revenue, totals.roomsSold),
    revpar: ratioOf(revenue, totals.available),
  }
}

/** From the API's answer to the view: whole units, and the ratios worked out here for display. Exported for its test. */
export function hotelRevenueViewOf(answer: HotelRevenueResponse, days: number, calculatedAt: Date): HotelRevenueView {
  const channelRevenue = answer.channels.reduce((sum, row) => sum + (unitsOf(row.roomRevenue) ?? 0), 0)
  const planNights = answer.ratePlans.reduce((sum, plan) => sum + plan.roomNights, 0)
  return {
    period: { days, from: fromWire(answer.period.from), to: fromWire(answer.period.to), previousFrom: fromWire(answer.period.previousFrom), previousTo: fromWire(answer.period.previousTo) },
    days: answer.nights.map((night) => ({ date: fromWire(night.date), ...revenueTotalsOf(night) })),
    current: revenueTotalsOf(answer.current),
    previous: revenueTotalsOf(answer.previous),
    pace: answer.pace.map((week) => ({ weekStart: fromWire(week.weekStart), capacity: week.capacity, onBooks: week.onBooks, occupancy: ratioOf(week.onBooks, week.capacity), pickup: week.pickup, revenue: unitsOf(week.roomRevenue) })),
    channels: answer.channels.map((row) => {
      const revenue = unitsOf(row.roomRevenue)
      return { channel: row.channel, reservations: row.stays, roomNights: row.roomNights, revenue, adr: ratioOf(revenue, row.roomNights), share: ratioOf(revenue, channelRevenue), lost: ratioOf(row.lost, row.due) }
    }),
    ratePlans: answer.ratePlans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      includes: plan.includes ?? '',
      adjustPct: plan.adjustmentBp / 100,
      roomNights: plan.roomNights,
      adr: ratioOf(unitsOf(plan.roomRevenue), plan.roomNights),
      share: ratioOf(plan.roomNights, planNights),
    })),
    calculatedAt,
  }
}

/** The hotel's revenue over the last `days` completed nights (7, 28 or 90), the period before, and the weeks ahead. */
export const getHotelRevenue = async (unitId: string, days: number): Promise<HotelRevenueView> =>
  hotelRevenueViewOf(await apiGet<HotelRevenueResponse>(`${accommodation(unitId)}/revenue?nights=${days}`), days, new Date())
