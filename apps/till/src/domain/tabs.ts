/**
 * Tables and their tabs, as the till shows them. Pure functions over what the
 * server sent, so the rules can be tested without a screen.
 *
 * Every amount here was worked out by the server from today's prices. Nothing
 * in this file adds prices up: a tab's total is shown as it came.
 */

import type { Floor, Tab } from '../data/types'

import { formatMoney } from './amount'

/** The most pieces of one article that one tap sequence may put on a table. The server has the same limit. */
export const MAX_ROUND_QUANTITY = 999

/** How many tables of the venue are being served. */
export const openTableCount = (floor: Floor | null | undefined): number =>
  floor?.areas.reduce((count, area) => count + area.tables.filter((table) => table.openTab !== null).length, 0) ?? 0

/**
 * "12,50 €": what a table owes, as the server worked it out. A venue with one
 * currency has one total; more than one are written side by side. Nothing on
 * the table is no total at all.
 */
export const formatTotals = (totals: readonly { currency: string; amount: number }[]): string =>
  totals.map((total) => formatMoney(total.amount, total.currency)).join(' + ')

/**
 * Is this tab still something to serve and charge? An emptied or paid tab
 * comes back from the server once, as the answer to the request that closed
 * it; after that the table is free.
 */
export const isOpen = (tab: Tab | null | undefined): tab is Tab => tab !== null && tab !== undefined && tab.status === 'open'
