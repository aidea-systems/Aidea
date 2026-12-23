import { apiGet, apiPatch, apiPost, apiPut } from '../api/http'
import type { MinibarItemResponse, MinibarRoomsResponse, StayMinibarResponse } from '../api/types'

import { withSentences } from './errors'
import { minorUnitsOf } from './hotel-setup'
import { nameOfWriter } from './tasks'

/**
 * The minibar (apps/api, ADR 0025, "The minibar, from the housekeeper's
 * phone"). Whoever records what was used sends a room, items and quantities;
 * the server finds the stay and works out the amounts, and its answer names
 * no guest, no bill and no amount.
 */

const accommodation = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}/accommodation`

const REFUSALS = {
  NoStayForMinibar: (answer: Record<string, unknown>) => `Nothing was recorded. The guest of room ${String(answer.roomNumber)} does not leave today, or nobody has left it in the last three days.`,
  MinibarItemNotOffered: 'One of those items is no longer on the list. Nothing was recorded. Close this window and open it again.',
  BillAlreadyInvoiced: 'Nothing was recorded: the guest has left and everything is invoiced. Tell the reception what was used.',
  DepartmentNotSetUp: 'Nothing was recorded: the minibar has no tax class at this property. An owner sets it with the bill settings.',
  BillNotSetUp: 'Nothing was recorded: this property has no bill settings yet, or they are in another currency.',
  MinibarItemNameAlreadyExists: (answer: Record<string, unknown>) => `“${String(answer.name)}” is on the list already. If it is switched off, switch it back on.`,
  CannotUpdateInactiveMinibarItem: 'This item is switched off. Switch it on to change it.',
  InvalidAmount: 'A price must be more than zero.',
  TaxClassInactive: 'That tax class is no longer in use. Choose another.',
  tax_class_not_found: 'That tax class does not belong to this property’s company.',
  minibar_item_not_found: 'The item was not found. It may belong to another property.',
  room_not_found: 'The room was not found. It may belong to another property.',
  BusinessUnitInactive: 'This property is closed, so nothing can be changed.',
  module_not_enabled: 'Rooms and reservations are switched off for this property.',
}

export interface MinibarRoundView {
  /** The rooms whose guest leaves today, by number. */
  rooms: { id: string; number: string; checkedAt?: Date }[]
  /** What is offered; empty at a property that keeps no minibar list. */
  items: { id: string; name: string }[]
}

/** The rooms to check today and what the minibar offers. */
export async function getMinibarRound(unitId: string): Promise<MinibarRoundView> {
  const answer = await apiGet<MinibarRoomsResponse>(`${accommodation(unitId)}/minibar/rooms`)
  return {
    rooms: answer.rooms.map((room) => ({ id: room.roomId, number: room.roomNumber, ...(room.checkedAt === null ? {} : { checkedAt: new Date(room.checkedAt) }) })),
    items: answer.items,
  }
}

/** Records what was used in a room, or with nothing that nothing was. `clientRequestId` is one id for every attempt to send it. */
export async function recordMinibar(unitId: string, check: { clientRequestId: string; roomId: string; used: { itemId: string; quantity: number }[] }): Promise<void> {
  await withSentences(() => apiPost(`${accommodation(unitId)}/minibar/checks`, check), REFUSALS)
}

export interface StayMinibarView {
  /** Whether the property keeps a minibar list at all. */
  offered: boolean
  lastCheck?: { at: Date; by: string; pieces: number }
}

/** Whether a stay's minibar was checked, for check-out. */
export async function getStayMinibar(unitId: string, reservationId: string): Promise<StayMinibarView> {
  const { offered, lastCheck } = await apiGet<StayMinibarResponse>(`${accommodation(unitId)}/reservations/${encodeURIComponent(reservationId)}/minibar`)
  return { offered, ...(lastCheck === null ? {} : { lastCheck: { at: new Date(lastCheck.at), by: nameOfWriter(lastCheck.by, lastCheck.byName), pieces: lastCheck.pieces } }) }
}

export interface MinibarItemView {
  id: string
  name: string
  /** For one, VAT included. */
  price: number
  /** Its own tax class; null: the minibar's of the bill settings. */
  taxClassId: string | null
  active: boolean
}

const itemViewOf = (item: MinibarItemResponse): MinibarItemView => ({ id: item.id, name: item.name, price: item.price.amount / 100, taxClassId: item.taxClassId, active: item.isActive })
const itemPath = (unitId: string, id: string) => `${accommodation(unitId)}/minibar/items/${encodeURIComponent(id)}`

/** The property's list in its order, those switched off included. For whoever sets the hotel up. */
export const listMinibarItems = async (unitId: string): Promise<MinibarItemView[]> =>
  (await apiGet<{ items: MinibarItemResponse[] }>(`${accommodation(unitId)}/minibar/items?includeInactive=true`)).items.map(itemViewOf)

export const addMinibarItem = async (unitId: string, item: { name: string; price: number }, currency: string): Promise<MinibarItemView> =>
  itemViewOf(await withSentences(() => apiPost<MinibarItemResponse>(`${accommodation(unitId)}/minibar/items`, { name: item.name, price: { amount: minorUnitsOf(item.price), currency } }), REFUSALS))

/** Changes what is given of an item. What is on a bill already keeps its name and price. */
export async function changeMinibarItem(unitId: string, id: string, changes: { name?: string; price?: number }, currency: string): Promise<void> {
  const body = { ...(changes.name === undefined ? {} : { name: changes.name }), ...(changes.price === undefined ? {} : { price: { amount: minorUnitsOf(changes.price), currency } }) }
  await withSentences(() => apiPatch<MinibarItemResponse>(itemPath(unitId, id), body), REFUSALS)
}

/** Gives an item a tax class of its own, or with null the minibar's. An owner's. */
export async function setMinibarItemTaxClass(unitId: string, id: string, taxClassId: string | null): Promise<void> {
  await withSentences(() => apiPut<MinibarItemResponse>(`${itemPath(unitId, id)}/tax-class`, { taxClassId }), REFUSALS)
}

export async function setMinibarItemActive(unitId: string, id: string, active: boolean): Promise<void> {
  await withSentences(() => apiPost<MinibarItemResponse>(`${itemPath(unitId, id)}/${active ? 'reactivate' : 'deactivate'}`), REFUSALS)
}
