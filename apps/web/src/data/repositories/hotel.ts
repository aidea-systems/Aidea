import { format, parse } from 'date-fns'

import { apiGet, apiPost } from '../api/http'
import type { BookingOptionsResponse, PriceResponse, ReservationResponse, ReservationsResponse, RoomBoardResponse, RoomChoicesResponse } from '../api/types'

import { withSentences } from './errors'

/**
 * A hotel's rooms and reservations, read from and written to the
 * accommodation module of this system.
 *
 * The views keep the shapes the screens were built for in the original
 * frontend, with three differences that follow from what the server holds
 * so far (ADR 0024, slice 1):
 *
 * - No balance, no check-in or check-out time and no guest profile on a
 *   reservation; no cleaning status on a room. Those arrive with the slices
 *   that record them. A field the server does not hold is left out, never
 *   invented.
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
  StatusChangeNotAllowed: (answer: Record<string, unknown>) => `This reservation is ${String(answer.status).replace('-', ' ')} and cannot be changed.`,
  TooEarlyForNoShow: 'A guest can be marked as a no-show from the day of arrival.',
  ReservationHoldsNoRoom: 'This reservation no longer holds a room.',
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
  /** `by` is a user's id. */
  history: { status: HotelReservationStatus; at: Date; by: string; note?: string }[]
}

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
    history: reservation.history.map((event) => ({
      status: event.status,
      at: new Date(event.at),
      by: event.by,
      ...(event.note === null ? {} : { note: event.note }),
    })),
  }
}

/** A room as the reception sees it. There is no cleaning status yet. */
export interface RoomView {
  id: string
  number: string
  floor: number
  typeId: string
  typeName: string
  /** The reservation that holds the room for tonight. The guest may not have arrived: arrivals are not recorded yet. */
  heldTonight?: { reservationId: string; guestName: string; departure: Date }
  /** The next reservation that will hold the room, arriving after today. */
  nextArrival?: { reservationId: string; guestName: string; arrival: Date }
}

/** From the API's room board to the views the screens read. Exported for its test. */
export function roomViewsOf(board: RoomBoardResponse): RoomView[] {
  return board.rooms.map((room) => ({
    id: room.id,
    number: room.number,
    floor: room.floor,
    typeId: room.roomTypeId,
    typeName: room.roomTypeName,
    ...(room.tonight === null ? {} : { heldTonight: { reservationId: room.tonight.reservationId, guestName: room.tonight.guestName, departure: fromWire(room.tonight.departure) } }),
    ...(room.next === null ? {} : { nextArrival: { reservationId: room.next.reservationId, guestName: room.next.guestName, arrival: fromWire(room.next.arrival) } }),
  }))
}

/** Every room of the venue in door-number order, with who holds it tonight and who holds it next. */
export const listRooms = async (unitId: string): Promise<RoomView[]> => roomViewsOf(await apiGet<RoomBoardResponse>(`${accommodation(unitId)}/room-board`))

/** More pages than this means something is wrong with the cursor, not that a hotel has 10,000 reservations in three months. */
const MAX_PAGES = 50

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
  /** The room the reservation holds. */
  held: boolean
}

/** The room a reservation holds, and the rooms of its type that are free for its nights. */
export const listRoomChoices = async (unitId: string, reservationId: string): Promise<RoomChoiceView[]> =>
  (await apiGet<RoomChoicesResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/room-choices`)).rooms.map((room) => ({
    id: room.id,
    number: room.number,
    floor: room.floor,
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
export const changeReservationRoom = async (unitId: string, reservationId: string, roomId: string): Promise<HotelReservationView> =>
  reservationViewOf(
    await withSentences(() => apiPost<ReservationResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/room`, { roomId }), REFUSALS),
  )
