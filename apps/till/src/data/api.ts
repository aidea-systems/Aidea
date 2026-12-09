import { apiGet, apiPost } from '@web/data/api/http'
import type { ModuleStatesResponse, OrganizationResponse } from '@web/data/api/types'

import type { CashMovementKind } from '../domain/cash-movements'

import { isTablesOff, isTillNotSetUp } from './errors'
import { fetchAllPages, pageQuery } from './pages'
import type {
  Article,
  ArticleGroup,
  ArticleGroupsResponse,
  ArticlesResponse,
  CashMovement,
  CashMovementsResponse,
  CurrentStaffSession,
  Floor,
  PaymentMethod,
  Receipt,
  ReceiptsPage,
  Register,
  RegistersResponse,
  Shift,
  StaffMember,
  StaffPageResponse,
  StartedStaffSession,
  Tab,
  TabChangeResponse,
  TableTabResponse,
  TillSettings,
} from './types'

/**
 * Everything the till asks of the API. Each function is one request (or one
 * list followed to its end); screens call these and nothing lower.
 *
 * The tablet's own sign-in travels with every request (apiGet / apiPost attach
 * it). Whoever stands at the tablet is said separately, by the staff session
 * token in `x-staff-session`. A PIN is sent exactly once, to log in, and is
 * never kept.
 */

const unitPath = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}`
const tillPath = (unitId: string) => `${unitPath(unitId)}/till`
const asStaff = (staffSession: string) => ({ headers: { 'x-staff-session': staffSession } })

// --- Setting the tablet up -------------------------------------------------

export interface Venue {
  id: string
  name: string
  industry: OrganizationResponse['businessUnits'][number]['industry']
  city: string | null
}

/** The venues of this organization that have a till: active, with the till module switched on. */
export async function listVenuesWithTill(): Promise<Venue[]> {
  const organization = await apiGet<OrganizationResponse>('/v1/organization')
  const active = organization.businessUnits.filter((unit) => unit.isActive)
  const states = await Promise.all(active.map((unit) => apiGet<ModuleStatesResponse>(`${unitPath(unit.id)}/modules`)))
  return active
    .filter((_, index) => states[index]?.modules.some((entry) => entry.key === 'till' && entry.enabled) ?? false)
    .map((unit) => ({ id: unit.id, name: unit.name, industry: unit.industry, city: unit.city }))
}

export async function listRegisters(unitId: string): Promise<Register[]> {
  return (await apiGet<RegistersResponse>(`${tillPath(unitId)}/registers`)).registers
}

// --- Who is at the tablet --------------------------------------------------

/** Everyone who works at the venue, by name. */
export function listStaff(unitId: string): Promise<StaffMember[]> {
  return fetchAllPages(async (cursor) => {
    const page = await apiGet<StaffPageResponse>(`/v1/staff${pageQuery(cursor, { businessUnitId: unitId })}`)
    // The route returns more about a person than a tablet should keep. Only the name goes on.
    return { rows: page.staff.map(({ id, name }) => ({ id, name })), nextCursor: page.nextCursor }
  })
}

/** Log in with a PIN. Answers with the session token, which is sent this once. */
export const startStaffSession = (unitId: string, staffMemberId: string, pin: string): Promise<StartedStaffSession> =>
  apiPost<StartedStaffSession>(`${unitPath(unitId)}/staff/${encodeURIComponent(staffMemberId)}/sessions`, { pin })

/** Is this session still good? Rejects with 403 `staff_session_not_valid` when it is not. */
export const getCurrentStaffSession = (unitId: string, staffSession: string): Promise<CurrentStaffSession> =>
  apiGet<CurrentStaffSession>(`${unitPath(unitId)}/staff-sessions/current`, asStaff(staffSession))

/** Log out. Always succeeds from the tablet's point of view. */
export const endStaffSession = (unitId: string, staffSession: string): Promise<unknown> =>
  apiPost<unknown>(`${unitPath(unitId)}/staff-sessions/end`, {}, asStaff(staffSession))

// --- The shift -------------------------------------------------------------

/** The register's open shift with its totals. Rejects with 404 `no_open_shift` when it has none. */
export const getCurrentShift = (unitId: string, registerId: string): Promise<Shift> =>
  apiGet<Shift>(`${tillPath(unitId)}/registers/${encodeURIComponent(registerId)}/shifts/current`)

export const openShift = (unitId: string, registerId: string, openingFloat: number, staffSession: string): Promise<Shift> =>
  apiPost<Shift>(`${tillPath(unitId)}/registers/${encodeURIComponent(registerId)}/shifts`, { openingFloat }, asStaff(staffSession))

/** Rejects with 409 `NoteRequiredForDifference` when the count differs and no note is given. */
export const closeShift = (unitId: string, shiftId: string, countedCash: number, note: string | null, staffSession: string): Promise<Shift> =>
  apiPost<Shift>(
    `${tillPath(unitId)}/shifts/${encodeURIComponent(shiftId)}/close`,
    note === null ? { countedCash } : { countedCash, note },
    asStaff(staffSession),
  )

// --- Selling ---------------------------------------------------------------

export interface PriceList {
  groups: ArticleGroup[]
  articles: Article[]
}

/** What the venue sells: its groups in their order, and every article that is on sale. */
export async function getPriceList(unitId: string): Promise<PriceList> {
  const catalog = `${unitPath(unitId)}/catalog`
  const [groups, articles] = await Promise.all([
    fetchAllPages(async (cursor) => {
      const page = await apiGet<ArticleGroupsResponse>(`${catalog}/article-groups${pageQuery(cursor)}`)
      return { rows: page.articleGroups, nextCursor: page.nextCursor }
    }),
    fetchAllPages(async (cursor) => {
      const page = await apiGet<ArticlesResponse>(`${catalog}/articles${pageQuery(cursor)}`)
      return { rows: page.articles, nextCursor: page.nextCursor }
    }),
  ])
  const byOrderThenName = <T extends { sortOrder: number; name: string }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'hr')
  return { groups: [...groups].sort(byOrderThenName), articles: [...articles].sort(byOrderThenName) }
}

export interface Sale {
  tillRegisterId: string
  paymentMethod: PaymentMethod
  /** The same id for every attempt to send this sale. */
  clientRequestId: string
  lines: { articleId: string; quantity: number }[]
}

/**
 * Ring up a sale. Articles and quantities only: the server reads the prices
 * and returns the receipt. Sending the same `clientRequestId` again returns
 * the same receipt, so a retry after a dropped connection is safe.
 */
export const issueReceipt = (unitId: string, sale: Sale, staffSession: string): Promise<Receipt> =>
  apiPost<Receipt>(`${tillPath(unitId)}/receipts`, sale, asStaff(staffSession))

// --- Receipts already issued ------------------------------------------------

/** How many receipts the list shows before "Show earlier". */
export const RECEIPTS_PER_PAGE = 50

/**
 * One page of a register's receipts, newest first: sales and cancellations
 * alike, of every shift. `cursor` is the `nextCursor` of the page before.
 */
export const listRegisterReceipts = (unitId: string, registerId: string, cursor: string | null): Promise<ReceiptsPage> =>
  apiGet<ReceiptsPage>(`${tillPath(unitId)}/receipts${pageQuery(cursor, { tillRegisterId: registerId }, RECEIPTS_PER_PAGE)}`)

/** One receipt with its lines, and what cancelled it or what it cancels. */
export const getReceipt = (unitId: string, receiptId: string): Promise<Receipt> =>
  apiGet<Receipt>(`${tillPath(unitId)}/receipts/${encodeURIComponent(receiptId)}`)

/**
 * Cancel a receipt. The receipt is not touched: the server issues a second
 * one that takes it back, and that is the answer. Sending the same
 * `clientRequestId` again returns the same cancellation.
 */
export const cancelReceipt = (unitId: string, receiptId: string, reason: string, clientRequestId: string, staffSession: string): Promise<Receipt> =>
  apiPost<Receipt>(`${tillPath(unitId)}/receipts/${encodeURIComponent(receiptId)}/cancel`, { reason, clientRequestId }, asStaff(staffSession))

// --- Cash in and out of the drawer ------------------------------------------

/**
 * Which accounts the venue's till has for cash movements. Null when the till
 * has no settings at all. The tablet reads only whether each is set: a kind
 * of movement whose account is missing would be refused by the server.
 */
export async function getTillSettings(unitId: string): Promise<TillSettings | null> {
  try {
    const settings = await apiGet<TillSettings>(`${tillPath(unitId)}/settings`)
    return { safeAccountId: settings.safeAccountId, paidOutAccountId: settings.paidOutAccountId }
  } catch (error) {
    if (isTillNotSetUp(error)) return null
    throw error
  }
}

/** Every record of a shift: movements, and the records that take one back. */
export function listShiftCashMovements(unitId: string, shiftId: string): Promise<CashMovement[]> {
  return fetchAllPages(async (cursor) => {
    const page = await apiGet<CashMovementsResponse>(`${tillPath(unitId)}/cash-movements${pageQuery(cursor, { shiftId })}`)
    return { rows: page.cashMovements, nextCursor: page.nextCursor }
  })
}

export interface NewCashMovement {
  kind: CashMovementKind
  /** Whole minor units, above zero. Which way the cash goes is the kind's business. */
  amount: number
  /** What for. Required for a payout. */
  description: string | null
  /** The same id for every attempt to record this movement. */
  clientRequestId: string
}

/** Record cash put into or taken out of the register's drawer. A repeat with the same `clientRequestId` records nothing new. */
export const recordCashMovement = (unitId: string, registerId: string, movement: NewCashMovement, staffSession: string): Promise<CashMovement> =>
  apiPost<CashMovement>(
    `${tillPath(unitId)}/registers/${encodeURIComponent(registerId)}/cash-movements`,
    movement.description === null
      ? { kind: movement.kind, amount: movement.amount, clientRequestId: movement.clientRequestId }
      : { kind: movement.kind, amount: movement.amount, description: movement.description, clientRequestId: movement.clientRequestId },
    asStaff(staffSession),
  )

/** Take a movement back. The answer is the record that does it. Only while the movement's shift is open. */
export const reverseCashMovement = (unitId: string, movementId: string, reason: string, clientRequestId: string, staffSession: string): Promise<CashMovement> =>
  apiPost<CashMovement>(`${tillPath(unitId)}/cash-movements/${encodeURIComponent(movementId)}/reverse`, { reason, clientRequestId }, asStaff(staffSession))

// --- Tables -----------------------------------------------------------------

const tablesPath = (unitId: string) => `${unitPath(unitId)}/table-service`
const tabOfTablePath = (unitId: string, tableId: string) => `${tablesPath(unitId)}/tables/${encodeURIComponent(tableId)}/tab`

/**
 * The venue's tables, area by area, each with its open tab if it is being
 * served. `null` when the venue does not serve tables: the module is off, and
 * the till then shows no way to them.
 */
export async function getFloor(unitId: string): Promise<Floor | null> {
  try {
    return await apiGet<Floor>(`${tablesPath(unitId)}/floor`)
  } catch (error) {
    if (isTablesOff(error)) return null
    throw error
  }
}

/** What is on one table: its open tab, or `null` when the table is free. */
export const getTableTab = async (unitId: string, tableId: string): Promise<Tab | null> =>
  (await apiGet<TableTabResponse>(tabOfTablePath(unitId, tableId))).tab

export interface Round {
  /** The same id for every attempt to send this round. */
  clientRequestId: string
  lines: { articleId: string; quantity: number }[]
}

/**
 * Put a round on a table. Articles and quantities only. The first round opens
 * the table's tab. Sending the same `clientRequestId` again writes nothing and
 * answers with the tab, so a retry after a dropped connection is safe.
 */
export const addToTab = async (unitId: string, tableId: string, round: Round, staffSession: string): Promise<Tab> =>
  (await apiPost<TabChangeResponse>(`${tabOfTablePath(unitId, tableId)}/lines`, round, asStaff(staffSession))).tab

export interface Removal {
  clientRequestId: string
  articleId: string
  quantity: number
  reason: string
}

/**
 * Take something off a table. Nothing is deleted: the server records the
 * removal with who did it and why. A tab with nothing left on it comes back
 * `emptied`, and the table is free.
 */
export const removeFromTab = async (unitId: string, tableId: string, removal: Removal, staffSession: string): Promise<Tab> =>
  (await apiPost<TabChangeResponse>(`${tabOfTablePath(unitId, tableId)}/removals`, removal, asStaff(staffSession))).tab

export interface TabPayment {
  /** The tab's version as it was last read: the total the guest was told. */
  version: number
  tillRegisterId: string
  paymentMethod: PaymentMethod
  /** The same id for every attempt to take this payment. */
  clientRequestId: string
}

/**
 * A table pays. No amount is sent: the server reads the prices, issues the
 * receipt on this tablet's register and closes the tab with it. The answer is
 * the receipt, as after a sale. A tab that changed since it was read is
 * refused, so the guest is never charged a total they were not told.
 */
export const payTab = (unitId: string, tabId: string, payment: TabPayment, staffSession: string): Promise<Receipt> =>
  apiPost<Receipt>(`${tablesPath(unitId)}/tabs/${encodeURIComponent(tabId)}/pay`, payment, asStaff(staffSession))
