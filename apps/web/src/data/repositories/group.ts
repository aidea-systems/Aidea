import { apiGet } from '../api/http'
import type { OrganizationResponse, OverviewResponse } from '../api/types'

import type { OrgIndustry } from './organization'

/**
 * The group layer's figures: what every venue took in, with the companies
 * and the group added up.
 *
 * They come from the ledger, through the owner's overview of the API: every
 * receipt a venue's till issues is posted there, tagged with the venue. So
 * these are the same sales Today and Menu show, seen across the organization.
 *
 * The views keep the shape the group screens were built for, without the
 * fields nothing here can fill: targets, cost of goods, labour, the estimated
 * contribution and guest ratings. Utilization is a hotel's only: its room
 * nights stayed out of those there were, from the same overview. A cafe's or
 * a restaurant's would rest on guests and time at a table, which nothing here
 * records, so they have none rather than an estimate. The overview also returns
 * expenses; they are left out on purpose. The only expenses in the ledger
 * today are cash paid out of a till, and a "result" made from those would
 * show every venue as almost pure profit.
 *
 * Amounts are whole currency units for display, converted once from the
 * API's minor units, as in ./sales.
 */

export interface PeriodFiguresView {
  /** Sales without tax. */
  revenue: number
}

export interface ConsolidatedView {
  current: PeriodFiguresView
  previous: PeriodFiguresView
}

export interface UnitPerformanceView extends ConsolidatedView {
  unitId: string
  name: string
  companyId: string
  industry: OrgIndustry
  city: string | null
  /** Set for an outlet: the unit it lives in. */
  parentUnitId?: string
  /** A venue with rooms: room nights stayed out of room nights there were, 0 to 1, in each period. null when there were none to sell. */
  utilization?: { value: number | null; previous: number | null }
}

export interface GroupPerformanceView {
  /** The period every figure covers, and the one it is compared with. Both ends included. */
  period: { days: number; from: Date; to: Date; previousFrom: Date; previousTo: Date }
  calculatedAt: Date
  group: ConsolidatedView & { id: string; name: string }
  companies: (ConsolidatedView & { id: string; name: string; unitIds: string[] })[]
  /** In the order of the organization: outlets follow the unit they live in. */
  units: UnitPerformanceView[]
}

/** The number of completed days the group layer looks at, and compares with as many before. */
export const GROUP_PERIOD_DAYS = 28

const DAY_MS = 86_400_000
const MINOR_UNITS = 100
/** The currency the group is shown in. Figures in another are not added in: two currencies do not add up. */
const GROUP_CURRENCY = 'EUR'

const isoOf = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const dayOf = (isoDate: string): Date => {
  const [year = 0, month = 1, day = 1] = isoDate.split('-').map(Number)
  return new Date(year, month - 1, day)
}
const shifted = (isoDate: string, days: number): string => new Date(Date.parse(`${isoDate}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10)

/**
 * The last `days` completed calendar days before `today` (YYYY-MM-DD), and as
 * many before those. The day that is still running is in neither, so both
 * periods hold whole days and the same weekdays.
 */
export function groupPeriods(today: string, days: number): { current: { from: string; to: string }; previous: { from: string; to: string } } {
  const to = shifted(today, -1)
  const from = shifted(to, -(days - 1))
  return { current: { from, to }, previous: { from: shifted(from, -days), to: shifted(from, -1) } }
}

const occupancyOf = (overview: OverviewResponse, unitId: string): number | null | undefined => {
  const nights = overview.businessUnits.find((entry) => entry.businessUnit.id === unitId)?.roomNights
  if (!nights) return undefined
  return nights.available > 0 ? nights.stayed / nights.available : null
}

const revenueOf = (overview: OverviewResponse, unitId: string): number => {
  const line = overview.businessUnits.find((entry) => entry.businessUnit.id === unitId)
  const minorUnits = line?.totals.find((total) => total.currency === GROUP_CURRENCY)?.revenue ?? 0
  return minorUnits / MINOR_UNITS
}

/**
 * From the organization and the overview of two periods to the view. The
 * units are the organization's, in its order; a venue with nothing posted has
 * zeros. A company and the group are plain sums of their units, so the cards
 * always add up to the figures above them. Revenue booked without a venue is
 * in none of them.
 */
export function groupPerformanceOf(
  organization: OrganizationResponse,
  current: OverviewResponse,
  previous: OverviewResponse,
  periods: ReturnType<typeof groupPeriods>,
  days: number,
  calculatedAt: Date,
): GroupPerformanceView {
  const units: UnitPerformanceView[] = organization.businessUnits
    .filter((unit) => unit.isActive)
    .map((unit) => {
      const occupancy = occupancyOf(current, unit.id)
      return {
        unitId: unit.id,
        name: unit.name,
        companyId: unit.legalEntityId,
        industry: unit.industry,
        city: unit.city,
        ...(unit.parentUnitId === null ? {} : { parentUnitId: unit.parentUnitId }),
        current: { revenue: revenueOf(current, unit.id) },
        previous: { revenue: revenueOf(previous, unit.id) },
        ...(occupancy === undefined ? {} : { utilization: { value: occupancy, previous: occupancyOf(previous, unit.id) ?? null } }),
      }
    })
  // In minor units, so that a sum of amounts with cents is exact.
  const total = (of: UnitPerformanceView[], pick: (unit: UnitPerformanceView) => number): number =>
    of.reduce((sum, unit) => sum + Math.round(pick(unit) * MINOR_UNITS), 0) / MINOR_UNITS
  const consolidated = (of: UnitPerformanceView[]): ConsolidatedView => ({
    current: { revenue: total(of, (unit) => unit.current.revenue) },
    previous: { revenue: total(of, (unit) => unit.previous.revenue) },
  })
  return {
    period: {
      days,
      from: dayOf(periods.current.from),
      to: dayOf(periods.current.to),
      previousFrom: dayOf(periods.previous.from),
      previousTo: dayOf(periods.previous.to),
    },
    calculatedAt,
    group: { id: organization.group.id, name: organization.group.name, ...consolidated(units) },
    companies: organization.legalEntities
      .map((company) => {
        const own = units.filter((unit) => unit.companyId === company.id)
        return { id: company.id, name: company.name, unitIds: own.map((unit) => unit.unitId), ...consolidated(own) }
      })
      .filter((company) => company.unitIds.length > 0),
    units,
  }
}

/** The revenue of every venue over the last 28 completed days and the 28 before, with the companies and the group added up. */
export async function getGroupPerformance(): Promise<GroupPerformanceView> {
  const now = new Date()
  const periods = groupPeriods(isoOf(now), GROUP_PERIOD_DAYS)
  const overview = (range: { from: string; to: string }) => apiGet<OverviewResponse>(`/v1/overview?from=${range.from}&to=${range.to}&granularity=month`)
  const [organization, current, previous] = await Promise.all([apiGet<OrganizationResponse>('/v1/organization'), overview(periods.current), overview(periods.previous)])
  return groupPerformanceOf(organization, current, previous, periods, GROUP_PERIOD_DAYS, now)
}
