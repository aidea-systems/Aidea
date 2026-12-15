import { ApiError, NotSignedInError } from '@web/data/api/http'
import { describe, expect, it } from 'vitest'

import { text } from '../text'
import { describePinProblem, describeProblem, differenceOf, isNoOpenShift, isStaffSessionEnded, isTabStale, isTablesOff, isTillNotSetUp } from './errors'

const time = (iso: string) => `[${iso}]`

describe('telling the person at the till what went wrong', () => {
  it('names what they can act on, and never shows the server’s code', () => {
    const cases: [unknown, string][] = [
      [new ApiError(403, 'staff_session_not_valid'), text.problems.sessionEnded],
      [new ApiError(409, 'NoOpenShift'), text.problems.noOpenShift],
      [new ApiError(404, 'no_open_shift'), text.problems.noOpenShift],
      [new ApiError(403, 'module_not_enabled'), text.problems.tillOff],
      [new ApiError(403, 'not_permitted', { error: 'not_permitted', permission: 'till.operate' }), text.problems.notPermitted],
      [new ApiError(403, 'staff_not_permitted', { error: 'staff_not_permitted', permission: 'cancel-receipts' }), text.problems.mayNotCancel],
      [new ApiError(403, 'staff_not_permitted', { error: 'staff_not_permitted', permission: 'take-back-cash' }), text.problems.mayNotTakeBackCash],
      [new ApiError(409, 'TillNotSetUp'), text.problems.tillNotSetUp],
      [new ApiError(409, 'TillRegisterNotUsable'), text.problems.registerNotUsable],
      [new ApiError(409, 'StaffMemberHasNoOib'), text.problems.staffHasNoOib],
      [new ApiError(409, 'ArticleInactive'), text.problems.articleUnavailable],
      [new ApiError(404, 'article_not_found'), text.problems.articleUnavailable],
      [new ApiError(409, 'ZeroTotal'), text.problems.zeroTotal],
      [new ApiError(409, 'AccountingPeriodClosed'), text.problems.periodClosed],
      [new ApiError(409, 'LedgerRefused'), text.problems.ledgerRefused],
      [new ApiError(404, 'till_settings_not_found'), text.problems.tillNotSetUp],
      // Cancelling a receipt.
      [new ApiError(404, 'receipt_not_found'), text.problems.receiptNotFound],
      [new ApiError(409, 'ReceiptAlreadyCancelled'), text.problems.receiptAlreadyCancelled],
      [new ApiError(409, 'CannotCancelACancellation'), text.problems.cannotCancelCancellation],
      // Cash in and out of the drawer.
      [new ApiError(409, 'CashMovementAccountNotSet'), text.problems.movementAccountNotSet],
      [new ApiError(400, 'description_required'), text.problems.movementDescriptionRequired],
      [new ApiError(404, 'cash_movement_not_found'), text.problems.movementNotFound],
      [new ApiError(409, 'CashMovementAlreadyReversed'), text.problems.movementAlreadyTakenBack],
      [new ApiError(409, 'CannotReverseAReversal'), text.problems.movementAlreadyTakenBack],
      [new ApiError(409, 'CashMovementShiftClosed'), text.problems.movementShiftClosed],
      // Tables.
      [new ApiError(409, 'TabChanged', { error: 'TabChanged', version: 3 }), text.problems.tabChanged],
      [new ApiError(409, 'TabNotOpen'), text.problems.tabNotOpen],
      [new ApiError(404, 'tab_not_found'), text.problems.tabNotOpen],
      [new ApiError(409, 'NoOpenTab'), text.problems.noOpenTab],
      [new ApiError(409, 'NotOnTab', { error: 'NotOnTab', onTab: 1 }), text.problems.notOnTab],
      [new ApiError(409, 'DiningTableInactive'), text.problems.tableNotUsable],
      [new ApiError(404, 'dining_table_not_found'), text.problems.tableNotUsable],
      [new ApiError(409, 'ArticleNotOnSale'), text.problems.articleUnavailable],
      // The answer names the module that is off: the tables, or the till itself.
      [new ApiError(403, 'module_not_enabled', { error: 'module_not_enabled', moduleKey: 'table-service' }), text.problems.tablesOff],
      [new ApiError(403, 'module_not_enabled', { error: 'module_not_enabled', moduleKey: 'till' }), text.problems.tillOff],
      [new ApiError(400, 'invalid_body'), text.problems.unknown],
      [new ApiError(503, 'unknown_error'), text.problems.offline],
      [new NotSignedInError(), text.problems.tabletSignedOut],
      // What fetch throws when there is no connection.
      [new TypeError('Failed to fetch'), text.problems.offline],
      [new Error('anything else'), text.problems.unknown],
      ['not even an error', text.problems.unknown],
    ]
    for (const [error, sentence] of cases) {
      expect(describeProblem(error)).toBe(sentence)
      expect(sentence).not.toMatch(/_|[a-z][A-Z]/)
    }
  })

  it('recognises a till that has no settings yet', () => {
    expect(isTillNotSetUp(new ApiError(404, 'till_settings_not_found'))).toBe(true)
    expect(isTillNotSetUp(new ApiError(404, 'receipt_not_found'))).toBe(false)
    expect(isTillNotSetUp(new TypeError('Failed to fetch'))).toBe(false)
  })

  it('recognises the two answers the screens react to', () => {
    expect(isStaffSessionEnded(new ApiError(403, 'staff_session_not_valid'))).toBe(true)
    expect(isStaffSessionEnded(new ApiError(403, 'module_not_enabled'))).toBe(false)
    expect(isNoOpenShift(new ApiError(409, 'NoOpenShift'))).toBe(true)
    expect(isNoOpenShift(new ApiError(404, 'no_open_shift'))).toBe(true)
    expect(isNoOpenShift(new Error('NoOpenShift'))).toBe(false)
  })
})

describe('answers about tables', () => {
  it('knows a venue that does not serve tables from a till that is off', () => {
    expect(isTablesOff(new ApiError(403, 'module_not_enabled', { moduleKey: 'table-service' }))).toBe(true)
    expect(isTablesOff(new ApiError(403, 'module_not_enabled', { moduleKey: 'till' }))).toBe(false)
    expect(isTablesOff(new ApiError(403, 'module_not_enabled'))).toBe(false)
    expect(isTablesOff(new Error('module_not_enabled'))).toBe(false)
  })

  it('knows when a table is no longer as the tablet showed it', () => {
    for (const code of ['TabChanged', 'TabNotOpen', 'tab_not_found', 'NoOpenTab', 'NotOnTab']) {
      expect(isTabStale(new ApiError(409, code)), code).toBe(true)
    }
    // The till's own refusals leave the table as it was.
    expect(isTabStale(new ApiError(409, 'NoOpenShift'))).toBe(false)
    expect(isTabStale(new TypeError('Failed to fetch'))).toBe(false)
  })
})

describe('a PIN that was not accepted', () => {
  it('says how many tries are left', () => {
    expect(describePinProblem(new ApiError(403, 'wrong_pin', { error: 'wrong_pin', attemptsLeft: 3 }), time)).toBe(
      'PIN nije ispravan. Još 3 pokušaja.',
    )
    expect(describePinProblem(new ApiError(403, 'wrong_pin', { error: 'wrong_pin', attemptsLeft: 1 }), time)).toBe(
      'PIN nije ispravan. Još jedan pokušaj.',
    )
  })

  it('says until when the person is locked out', () => {
    const locked = new ApiError(423, 'staff_pin_locked', { error: 'staff_pin_locked', lockedUntil: '2026-12-08T10:05:00.000Z' })
    expect(describePinProblem(locked, time)).toBe('Previše pogrešnih PIN-ova. Pokušajte ponovno nakon [2026-12-08T10:05:00.000Z].')
  })

  it('says when the person cannot log in here, and falls back for the rest', () => {
    expect(describePinProblem(new ApiError(404, 'staff_member_not_found'), time)).toBe(text.staffLogin.notHere)
    expect(describePinProblem(new ApiError(403, 'wrong_pin'), time)).toBe(text.problems.unknown)
    expect(describePinProblem(new TypeError('Failed to fetch'), time)).toBe(text.problems.offline)
  })
})

describe('a count that differs', () => {
  it('reads both amounts from the server’s answer', () => {
    const refused = new ApiError(409, 'NoteRequiredForDifference', {
      error: 'NoteRequiredForDifference',
      expectedCash: 5810,
      countedCash: 5610,
    })
    expect(differenceOf(refused)).toEqual({ expectedCash: 5810, countedCash: 5610 })
  })

  it('is not read out of anything else', () => {
    expect(differenceOf(new ApiError(409, 'TillShiftAlreadyClosed'))).toBeNull()
    expect(differenceOf(new ApiError(409, 'NoteRequiredForDifference', { expectedCash: 'a lot' }))).toBeNull()
    expect(differenceOf(new Error('x'))).toBeNull()
  })
})
