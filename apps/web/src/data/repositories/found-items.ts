import { apiGet, apiPatch, apiPost } from '../api/http'
import type { FoundItemResponse, RegisteredFoundItemResponse } from '../api/types'

import { withSentences } from './errors'
import { nameOfWriter } from './tasks'

/**
 * Lost and found (apps/api, ADR 0024, "Lost and found"): what guests leave
 * behind. Whoever finds a thing registers it and is told no stay; the list,
 * with the stay that last left each room, is for the reception and whoever
 * runs the property.
 *
 * A description and a closing note can name a person. Nothing here keeps
 * either beyond what the screen that asked is showing.
 */

const base = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}/accommodation/found-items`

export type FoundItemStatus = FoundItemResponse['status']
/** The ways an item stops being kept. Final. */
export type FoundItemOutcome = Exclude<FoundItemStatus, 'stored'>

export interface FoundItemView {
  id: string
  description: string
  foundAt: Date
  /** Absent for something found in a public area. */
  roomNumber?: string
  /** Who registered it: a user's name, "Sample data" for the seed, or "A colleague". */
  finder: string
  storage: string
  status: FoundItemStatus
  /** The stay that last left the room: a fact about the room, not a verdict about whose the thing is. */
  lastStay?: { reservationId: string; code: string; checkedOutAt?: Date }
  closed?: { at: Date; by: string; note?: string }
}

/** Longest each may be, as the server takes them. */
export const FOUND_ITEM_LIMITS = { description: 200, storage: 100, note: 300 } as const

const REFUSALS = {
  FoundItemClosed: (answer: Record<string, unknown>) =>
    `This item has already been ${answer.status === 'returned' ? 'returned' : answer.status === 'handed-over' ? 'handed over to the police' : 'disposed of'}. Nothing was changed.`,
  ClosingNoteRequired: 'Say who took it, or how it was sent.',
  found_item_not_found: 'The item was not found. It may belong to another property.',
  room_not_found: 'The room was not found. It may belong to another property.',
  BusinessUnitInactive: 'This property is closed, so nothing can be changed.',
  module_not_enabled: 'Rooms and reservations are switched off for this property.',
}

/** From the API's item to the view the list reads. Exported for its test. */
export function foundItemViewOf(item: FoundItemResponse): FoundItemView {
  return {
    id: item.id,
    description: item.description,
    foundAt: new Date(item.foundAt),
    ...(item.roomNumber === null ? {} : { roomNumber: item.roomNumber }),
    finder: nameOfWriter(item.foundBy, item.foundByName),
    storage: item.storage,
    status: item.status,
    ...(item.lastStay === null
      ? {}
      : { lastStay: { reservationId: item.lastStay.reservationId, code: item.lastStay.code, ...(item.lastStay.checkedOutAt === null ? {} : { checkedOutAt: new Date(item.lastStay.checkedOutAt) }) } }),
    ...(item.closing === null ? {} : { closed: { at: new Date(item.closing.at), by: nameOfWriter(item.closing.by, item.closing.byName), ...(item.closing.note === null ? {} : { note: item.closing.note }) } }),
  }
}

/** Everything still kept, and what ended in the last ninety days, the newest found first; or everything found after one stay. */
export async function listFoundItems(unitId: string, about: { reservationId?: string } = {}): Promise<FoundItemView[]> {
  const query = about.reservationId === undefined ? '' : `?reservationId=${encodeURIComponent(about.reservationId)}`
  return (await apiGet<{ items: FoundItemResponse[] }>(`${base(unitId)}${query}`)).items.map(foundItemViewOf)
}

/** Says that something was found. The answer names no stay. `clientRequestId` is one id for every attempt to send this item. */
export async function registerFoundItem(input: { unitId: string; clientRequestId: string; description: string; storage: string; roomId?: string }): Promise<{ description: string; roomNumber?: string }> {
  const item = await withSentences(
    () =>
      apiPost<RegisteredFoundItemResponse>(base(input.unitId), {
        clientRequestId: input.clientRequestId,
        description: input.description,
        storage: input.storage,
        ...(input.roomId === undefined ? {} : { roomId: input.roomId }),
      }),
    REFUSALS,
  )
  return { description: item.description, ...(item.roomNumber === null ? {} : { roomNumber: item.roomNumber }) }
}

/** Corrects what an item is called or where it is kept, while it is kept. */
export const updateFoundItem = async (unitId: string, itemId: string, fields: { description?: string; storage?: string }): Promise<FoundItemView> =>
  foundItemViewOf(await withSentences(() => apiPatch<FoundItemResponse>(`${base(unitId)}/${encodeURIComponent(itemId)}`, fields), REFUSALS))

/** Ends an item: returned, handed over to the police, or disposed of. */
export const closeFoundItem = async (unitId: string, itemId: string, outcome: FoundItemOutcome, note: string): Promise<FoundItemView> =>
  foundItemViewOf(await withSentences(() => apiPost<FoundItemResponse>(`${base(unitId)}/${encodeURIComponent(itemId)}/close`, { outcome, ...(note.trim() ? { note: note.trim() } : {}) }), REFUSALS))
