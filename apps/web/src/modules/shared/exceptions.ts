import { unitHref, type Access } from '@/core/access'
import { formatDate, formatMoney } from '@/core/format'
import type { ExceptionView } from '@/data/repositories'

/**
 * How an exception is worded and where it leads, for the group layer and a
 * venue's Today. The server
 * gives each finding a kind and its facts (apps/api, GET /v1/exceptions);
 * the sentence and the link are made here. No guest's name is in any of it.
 *
 * The original resolves its exceptions against the screens of each
 * industry pack; here each kind names the screen that deals with it, and a
 * finding whose screen the reader may not open (or that has not moved into
 * this app) opens the venue instead.
 */

/** An exception the signed-in user may see, with its sentence and where it leads. */
export type OpenException = ExceptionView & {
  sentence: string
  href: string
  /** The screen it opens: "Front desk", "Rooms", or the venue's home. */
  screen: string
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Euros as the screens show them; any other currency with its code. */
const amount = (value: number, currency: string) => (currency === 'EUR' ? formatMoney(value) : `${value.toFixed(2)} ${currency}`)

/** The sentence of a finding, and the screen of its venue that deals with it (a path under the unit, with a query). */
export function describeException(entry: ExceptionView): { sentence: string; path: string; query?: string } {
  switch (entry.kind) {
    case 'receipts-not-fiscalized':
      return { sentence: `${count(entry.receipts, 'receipt')} not yet delivered for fiscalization`, path: '' }
    case 'guests-not-registered':
      return {
        sentence:
          entry.refusedReports > 0
            ? `${count(entry.stays, 'stay')} with guests not registered; ${count(entry.refusedReports, 'report')} refused by the register`
            : `${count(entry.stays, 'stay')} with guests not registered a day after check-in`,
        path: 'front-desk',
        query: 'tab=to-register',
      }
    case 'stays-left-unpaid':
      return { sentence: `${count(entry.stays, 'stay')} ended with the bill still open`, path: 'front-desk', query: 'tab=unpaid' }
    case 'arrivals-overdue':
      return {
        sentence: `${count(entry.reservations, 'guest')} due on an earlier day neither arrived nor marked a no-show`,
        path: 'front-desk',
      }
    case 'shift-left-open':
      return { sentence: `Till shift on ${entry.register.name} (${entry.register.code}) still open from ${formatDate(entry.businessDate)}`, path: '' }
    case 'cash-difference':
      return {
        sentence: `Drawer of ${entry.register.name} (${entry.register.code}) was ${amount(Math.abs(entry.difference), entry.currency)} ${entry.difference < 0 ? 'short' : 'over'} at the close of ${formatDate(entry.at)}`,
        path: '',
      }
    case 'room-out-of-order':
      return { sentence: `Room ${entry.roomNumber} is out of order: ${entry.reason}`, path: 'rooms', query: `record=${encodeURIComponent(entry.roomId)}` }
  }
}

/** The finding with its words and link, or null when the user may not open its venue at all. */
export function resolveException(entry: ExceptionView, access: Access): OpenException | null {
  const landing = access.unitLanding(entry.unitId)
  if (landing === null) return null
  const { sentence, path, query } = describeException(entry)
  if (path !== '' && access.canOpenUnitPath(entry.unitId, path)) {
    return { ...entry, sentence, href: `${unitHref(entry.unitId, path)}${query ? `?${query}` : ''}`, screen: access.navItemAt(entry.unitId, path)?.label ?? 'Home' }
  }
  return { ...entry, sentence, href: landing, screen: 'Home' }
}

const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 } as const

/** The worst severity among some exceptions, for the chip on a unit card. */
export function worstSeverity(entries: OpenException[]): OpenException['severity'] | null {
  return entries.reduce<OpenException['severity'] | null>(
    (worst, entry) => (worst === null || SEVERITY_RANK[entry.severity] < SEVERITY_RANK[worst] ? entry.severity : worst),
    null,
  )
}
