/**
 * The answers of the API that the till reads, as the API sends them. Written
 * by hand from the routes in apps/api, like apps/web/src/data/api/types.ts;
 * when a route changes its answer, the type here changes with it. Only the
 * fields this app uses are listed.
 *
 * Every amount is whole minor units (cents) of the `currency` beside it.
 */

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

/** GET /v1/staff. Only the name is read: the tablet shows it and nothing else. */
export interface StaffMember {
  id: string
  name: string
}
export interface StaffPageResponse {
  staff: StaffMember[]
  nextCursor: string | null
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
  cashMovements: { kind: 'to_safe' | 'from_safe' | 'paid_out'; count: number; total: number }[]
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
  articleName: string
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

/** POST .../till/receipts */
export interface Receipt {
  id: string
  /** As printed: number/premises/register. */
  receiptNumber: string
  issuedAt: string
  operatorName: string
  paymentMethod: PaymentMethod
  currency: string
  total: number
  totalNet: number
  totalVat: number
  totalConsumptionTax: number
  lines: ReceiptLine[]
  taxes: ReceiptTax[]
  fiscal: {
    status: 'pending' | 'fiscalized'
    zki: string | null
    jir: string | null
    /** The sentence that must be shown with a receipt no tax authority has seen. Null otherwise. */
    notice: string | null
  }
}
