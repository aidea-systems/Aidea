/**
 * The answers of the API that the till reads, as the API sends them. Written
 * by hand from the routes in apps/api, like apps/web/src/data/api/types.ts;
 * when a route changes its answer, the type here changes with it. Only the
 * fields this app uses are listed.
 *
 * Every amount is whole minor units (cents) of the `currency` beside it.
 */

import type { CashMovementKind } from '../domain/cash-movements'

export type PaymentMethod = 'cash' | 'card'

/** GET /v1/business-units/:unitId/till/registers */
export interface Register {
  id: string
  cashRegister: {
    /** The third part of a receipt number. */
    code: string
    name: string
    /** The second part of a receipt number. */
    premisesCode: string
    currency: string
  }
  /** Would a sale from this register be accepted right now? */
  canSell: boolean
}
export interface RegistersResponse {
  registers: Register[]
}

/** One of the people who work at the venue: the name the tablet shows, and the id it logs in with. */
export interface StaffMember {
  id: string
  name: string
}
/** GET .../staff-names */
export interface StaffNamesResponse {
  items: StaffMember[]
}

/** POST .../staff/:id/sessions */
export interface StartedStaffSession {
  /** Sent once. The tablet keeps it until log-out. */
  token: string
  expiresAt: string
  staffMember: StaffMember
}

/** GET .../staff-sessions/current */
export interface CurrentStaffSession {
  expiresAt: string
  staffMember: StaffMember
}

/** GET .../catalog/article-groups */
export interface ArticleGroup {
  id: string
  name: string
  sortOrder: number
}
export interface ArticleGroupsResponse {
  articleGroups: ArticleGroup[]
  nextCursor: string | null
}

/** GET .../catalog/articles */
export interface Article {
  id: string
  articleGroupId: string
  name: string
  /** For one piece, tax included. */
  price: { amount: number; currency: string }
  sortOrder: number
}
export interface ArticlesResponse {
  articles: Article[]
  nextCursor: string | null
}

export interface ShiftTotals {
  saleCount: number
  cancellationCount: number
  total: number
  totalNet: number
  totalVat: number
  totalConsumptionTax: number
  byPaymentMethod: { paymentMethod: PaymentMethod; total: number }[]
  byStaffMember: { staffMemberId: string; name: string; saleCount: number; cancellationCount: number; total: number }[]
  /** Per kind: how many movements stand (one taken back is not counted) and what they add up to. */
  cashMovements: { kind: CashMovementKind; count: number; total: number }[]
  /** What the drawer should hold now. */
  expectedCash: number
}

/** A till shift with what its receipts add up to. */
export interface Shift {
  id: string
  tillRegisterId: string
  status: 'open' | 'closed'
  currency: string
  openedAt: string
  openedBy: { staffMemberId: string; name: string }
  openingFloat: number
  closing: {
    at: string
    by: { staffMemberId: string; name: string }
    expectedCash: number
    countedCash: number
    /** Counted minus expected: negative when cash is missing. */
    difference: number
    note: string | null
  } | null
  totals: ShiftTotals
}

export interface ReceiptLine {
  lineNumber: number
  /** Null on a line that is no article: a receipt issued for another part of the system, a hotel guest's bill. */
  articleId: string | null
  articleName: string
  /** Negative on a cancellation. */
  quantity: number
  unitPrice: number
  lineTotal: number
}

export interface ReceiptTax {
  vatRateBp: number
  consumptionTaxRateBp: number
  gross: number
  net: number
  vat: number
  consumptionTax: number
}

/** Another receipt, named the way it is printed. */
export interface ReceiptReference {
  id: string
  receiptNumber: string
  issuedAt: string
}

/**
 * A receipt as the list returns it: without lines. GET .../till/receipts
 *
 * A receipt is never changed. A sale that was taken back is still there, and
 * names the receipt that cancelled it; that second receipt is of kind
 * `cancellation`, with every amount negative.
 */
export interface ReceiptSummary {
  id: string
  /** As printed: number/premises/register. */
  receiptNumber: string
  issuedAt: string
  operatorName: string
  paymentMethod: PaymentMethod
  currency: string
  /** Negative on a cancellation. */
  total: number
  kind: 'sale' | 'cancellation'
  /** On a cancellation: why. */
  cancellationReason: string | null
  /** On a sale that was cancelled: the cancellation. */
  cancelledByReceiptId: string | null
  /** The till shift it was issued in. */
  shiftId: string
  /**
   * Set when the receipt was issued for another part of the system (a hotel
   * guest's bill): only there can it be cancelled, never at the till.
   */
  sourceModule: string | null
}
export interface ReceiptsPage {
  receipts: ReceiptSummary[]
  nextCursor: string | null
}

/** A receipt with its lines: POST .../till/receipts, POST .../receipts/:id/cancel, GET .../receipts/:id */
export interface Receipt extends ReceiptSummary {
  totalNet: number
  totalVat: number
  totalConsumptionTax: number
  lines: ReceiptLine[]
  taxes: ReceiptTax[]
  /** On a cancellation: the receipt it takes back. */
  cancels: ReceiptReference | null
  /** On a sale that was cancelled: the receipt that took it back. */
  cancelledBy: ReceiptReference | null
  fiscal: {
    status: 'pending' | 'fiscalized'
    zki: string | null
    jir: string | null
    /** The sentence that must be shown with a receipt no tax authority has seen. Null otherwise. */
    notice: string | null
  }
}

/**
 * Cash put into or taken out of a drawer without a sale.
 * GET .../till/cash-movements, POST .../registers/:id/cash-movements
 *
 * Never changed either. One that was wrong is taken back by a second record
 * of the same kind with a negative amount, which names it and says why.
 */
export interface CashMovement {
  id: string
  shiftId: string
  kind: CashMovementKind
  currency: string
  /** Positive on a movement, negative on the record that takes one back. */
  amount: number
  description: string | null
  occurredAt: string
  by: { staffMemberId: string; name: string }
  /** On a record that takes a movement back: that movement, and why. */
  reversesMovementId: string | null
  reversalReason: string | null
  /** On a movement that was taken back: the record that did it. */
  reversedByMovementId: string | null
}
export interface CashMovementsResponse {
  cashMovements: CashMovement[]
  nextCursor: string | null
}

/** GET .../till/settings. Only what says which cash movements the venue can record. */
export interface TillSettings {
  /** Null until the owner names the account for the safe: no cash to or from the safe. */
  safeAccountId: string | null
  /** Null until the owner names the account for payouts: nothing can be paid out of a drawer. */
  paidOutAccountId: string | null
}

/**
 * A table's tab without its items, as the floor shows it.
 * Amounts are today's prices, worked out when the tab is read; a tab stores
 * what was ordered and no amounts.
 */
export interface TabSummary {
  id: string
  diningTableId: string
  status: 'open' | 'paid' | 'emptied'
  /** What a payment must name: the tab as this answer shows it. */
  version: number
  openedAt: string
  openedBy: { name: string }
  /** How many pieces are on the table. */
  pieces: number
  /** One total per currency; a venue with one currency has one. */
  totals: { currency: string; amount: number }[]
}

/** One article on a table, at today's price. */
export interface TabItem {
  articleId: string
  articleName: string
  quantity: number
  currency: string
  unitPrice: number
  lineTotal: number
  /** False when the article was taken off sale after it was ordered. It is charged all the same. */
  onSale: boolean
}

/** A tab with what is on it. GET .../table-service/tables/:id/tab, and the answer to every change of a tab. */
export interface Tab extends TabSummary {
  items: TabItem[]
}
export interface TableTabResponse {
  tab: Tab | null
}
export interface TabChangeResponse {
  tab: Tab
  repeated: boolean
}

/** GET .../table-service/floor: the venue's tables, area by area, each with its open tab or none. */
export interface FloorTable {
  id: string
  label: string
  seats: number
  openTab: TabSummary | null
}
export interface FloorArea {
  id: string
  name: string
  tables: FloorTable[]
}
export interface Floor {
  areas: FloorArea[]
}
