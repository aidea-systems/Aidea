import { ApiError, NotSignedInError } from '@web/data/api/http'

import { text } from '../text'

/** One field of the server's answer to a refused request, if it is there. */
const field = (payload: unknown, name: string): unknown =>
  typeof payload === 'object' && payload !== null && name in payload ? (payload as Record<string, unknown>)[name] : undefined

/**
 * What to tell the person at the till when a request fails: one sentence they
 * can act on. The server's own code is never shown.
 */
export function describeProblem(error: unknown): string {
  const p = text.problems
  if (error instanceof NotSignedInError) return p.tabletSignedOut
  if (!(error instanceof ApiError)) {
    // fetch itself failed: no connection, or the server is down.
    return error instanceof TypeError ? p.offline : p.unknown
  }
  switch (error.code) {
    case 'staff_session_not_valid':
      return p.sessionEnded
    case 'NoOpenShift':
    case 'no_open_shift':
      return p.noOpenShift
    case 'not_permitted':
      // The role of the account the tablet is signed in with does not include this (apps/api, ADR 0026).
      return p.notPermitted
    case 'staff_not_permitted':
      // The person logged in at the till may not do this; the answer names the permission.
      return field(error.payload, 'permission') === 'take-back-cash' ? p.mayNotTakeBackCash : p.mayNotCancel
    case 'module_not_enabled':
      // The answer says which module is off: the till itself, or only the tables.
      return field(error.payload, 'moduleKey') === 'table-service' ? p.tablesOff : p.tillOff
    case 'TillNotSetUp':
    case 'till_settings_not_found':
      return p.tillNotSetUp
    case 'TillRegisterNotUsable':
      return p.registerNotUsable
    case 'StaffMemberHasNoOib':
      return p.staffHasNoOib
    case 'ArticleInactive':
    case 'ArticleNotOnSale':
    case 'article_not_found':
    case 'TaxClassInactive':
    case 'ArticleCurrencyMismatch':
      return p.articleUnavailable
    case 'ZeroTotal':
      return p.zeroTotal
    case 'TillShiftAlreadyOpen':
      return p.shiftAlreadyOpen
    case 'TillShiftAlreadyClosed':
      return p.shiftAlreadyClosed
    case 'AccountingPeriodClosed':
      return p.periodClosed
    case 'LedgerRefused':
      return p.ledgerRefused
    case 'receipt_not_found':
      return p.receiptNotFound
    case 'ReceiptAlreadyCancelled':
      return p.receiptAlreadyCancelled
    case 'CannotCancelACancellation':
      return p.cannotCancelCancellation
    case 'ReceiptOwnedByModule':
      return p.receiptOfAnotherPart
    case 'CashMovementAccountNotSet':
      return p.movementAccountNotSet
    case 'description_required':
      return p.movementDescriptionRequired
    case 'cash_movement_not_found':
      return p.movementNotFound
    case 'CashMovementAlreadyReversed':
    case 'CannotReverseAReversal':
      return p.movementAlreadyTakenBack
    case 'CashMovementShiftClosed':
      return p.movementShiftClosed
    case 'TabChanged':
      return p.tabChanged
    case 'TabNotOpen':
    case 'tab_not_found':
      return p.tabNotOpen
    case 'NoOpenTab':
      return p.noOpenTab
    case 'NotOnTab':
      return p.notOnTab
    case 'DiningTableInactive':
    case 'dining_table_not_found':
      return p.tableNotUsable
    default:
      return error.status >= 500 ? p.offline : p.unknown
  }
}

/** Did the server say that nobody is logged in at the till any more? */
export const isStaffSessionEnded = (error: unknown): boolean => error instanceof ApiError && error.code === 'staff_session_not_valid'

/** Did the server say that the register has no open shift? */
export const isNoOpenShift = (error: unknown): boolean =>
  error instanceof ApiError && (error.code === 'NoOpenShift' || error.code === 'no_open_shift')

/**
 * A PIN that was not accepted, in words. The server says how many tries are
 * left, or until when the person is locked out; it never says anything about
 * the PIN itself.
 */
export function describePinProblem(error: unknown, formatTime: (iso: string) => string): string {
  if (error instanceof ApiError) {
    if (error.code === 'wrong_pin') {
      const attemptsLeft = field(error.payload, 'attemptsLeft')
      if (typeof attemptsLeft === 'number') return text.staffLogin.wrongPin(attemptsLeft)
    }
    if (error.code === 'staff_pin_locked') {
      const lockedUntil = field(error.payload, 'lockedUntil')
      if (typeof lockedUntil === 'string') return text.staffLogin.locked(formatTime(lockedUntil))
    }
    if (error.status === 404) return text.staffLogin.notHere
  }
  return describeProblem(error)
}

/**
 * The server refused to close a shift because the count differs from what the
 * drawer should hold and no note came with it. It says both amounts, so the
 * screen can show them and ask for the note.
 */
export function differenceOf(error: unknown): { expectedCash: number; countedCash: number } | null {
  if (!(error instanceof ApiError) || error.code !== 'NoteRequiredForDifference') return null
  const expectedCash = field(error.payload, 'expectedCash')
  const countedCash = field(error.payload, 'countedCash')
  return typeof expectedCash === 'number' && typeof countedCash === 'number' ? { expectedCash, countedCash } : null
}

/** Did the server say that the venue's till has no settings yet? An answer to "which cash movements can be recorded": none. */
export const isTillNotSetUp = (error: unknown): boolean => error instanceof ApiError && error.code === 'till_settings_not_found'

/** Did the server say that this venue does not serve tables? An answer to "what is the floor": there is none. */
export const isTablesOff = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'module_not_enabled' && field(error.payload, 'moduleKey') === 'table-service'

/**
 * Did the server say that the tab is no longer as this tablet showed it?
 * Something was put on or taken off from another tablet, or the table was
 * paid there. The tab is read again before anything else is done with it.
 */
export const isTabStale = (error: unknown): boolean =>
  error instanceof ApiError && ['TabChanged', 'TabNotOpen', 'tab_not_found', 'NoOpenTab', 'NotOnTab'].includes(error.code)
