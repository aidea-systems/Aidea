import { apiGet, apiPost } from '@web/data/api/http'
import type { ModuleStatesResponse, OrganizationResponse } from '@web/data/api/types'

import { fetchAllPages, pageQuery } from './pages'
import type {
  Article,
  ArticleGroup,
  ArticleGroupsResponse,
  ArticlesResponse,
  CurrentStaffSession,
  PaymentMethod,
  Receipt,
  Register,
  RegistersResponse,
  Shift,
  StaffMember,
  StaffPageResponse,
  StartedStaffSession,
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
