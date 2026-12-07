import { apiGet } from '../api/http'
import type { OrganizationResponse, StaffPageResponse } from '../api/types'

/**
 * The organization, read from the API (GET /v1/organization): the group is the
 * tenant, a company is a legal entity, a unit is a business unit and an outlet
 * is a business unit inside another one.
 *
 * The view shapes are the ones the screens were built for. Where the backend
 * does not hold something yet, the field is optional and the screen leaves it out.
 */

export type OrgNodeKind = 'group' | 'company' | 'unit' | 'outlet'
export type OrgIndustry = 'hotel' | 'cafe' | 'restaurant' | 'nightclub'

/** One node of the organization tree, ready for the context switcher. */
export interface OrgNodeView {
  id: string
  kind: OrgNodeKind
  name: string
  /** null for the group. */
  parentId: string | null
  /** Set for units and outlets: which application opens. */
  industry?: OrgIndustry
  city?: string
}

export interface OrganizationView {
  /** Parents always come before their children. */
  nodes: OrgNodeView[]
}

/** The tree for the shell: group, then each company followed by its units, each unit followed by its outlets. */
export function organizationViewOf(response: OrganizationResponse): OrganizationView {
  const nodes: OrgNodeView[] = [{ id: response.group.id, kind: 'group', name: response.group.name, parentId: null }]
  for (const company of response.legalEntities) {
    nodes.push({ id: company.id, kind: 'company', name: company.name, parentId: response.group.id })
    // The API already lists a company's units in tree order: each unit, then its outlets.
    for (const unit of response.businessUnits.filter((entry) => entry.legalEntityId === company.id)) {
      nodes.push({
        id: unit.id,
        kind: unit.parentUnitId ? 'outlet' : 'unit',
        name: unit.name,
        parentId: unit.parentUnitId ?? company.id,
        industry: unit.industry,
        city: unit.city ?? undefined,
      })
    }
  }
  return { nodes }
}

/** The whole organization of the signed-in user. */
export function getOrganization(): Promise<OrganizationView> {
  return apiGet<OrganizationResponse>('/v1/organization').then(organizationViewOf)
}

/* ---------- Administration, Organization (spec 8.8) ---------- */

export interface OrgUnitDetailView {
  id: string
  name: string
  kind: 'unit' | 'outlet'
  industry: OrgIndustry
  companyId: string
  /** Set for an outlet: the unit it lives in. */
  parentUnitId?: string
  /** Absent until someone has entered it. */
  city?: string
  /** Absent until someone has entered it. */
  address?: string
  /** Clock hours. A business day that ends at or before the hour it starts runs past midnight. */
  businessDay: { startHour: number; endHour: number }
  /**
   * Trading hours, counted from midnight of the business date: 29 is 05:00 the
   * next morning. Absent: the backend does not hold trading hours yet.
   */
  opens?: number
  closes?: number
  /** Empty: the backend has no departments yet. */
  departments: { name: string; employees: number }[]
  /** The staff members who work at the unit. */
  employees: number
  /** Its size, in the words of its industry: "86 rooms on 4 floors". Empty until those are stored. */
  facts: string[]
}

export interface OrganizationDetailView {
  group: { id: string; name: string }
  /** `city` is absent: a legal entity has no city in the backend. */
  companies: { id: string; name: string; city?: string }[]
  /** Outlets follow the unit they live in. */
  units: OrgUnitDetailView[]
}

/**
 * The backend stores the hour a business day starts and nothing else: a
 * business day is the 24 hours from that hour. Midnight to midnight is the
 * calendar day, which the screen names as such.
 */
export const businessDayOf = (startHour: number): OrgUnitDetailView['businessDay'] => ({
  startHour,
  endHour: startHour === 0 ? 24 : startHour,
})

export function organizationDetailOf(response: OrganizationResponse, employees: ReadonlyMap<string, number>): OrganizationDetailView {
  return {
    group: { ...response.group },
    companies: response.legalEntities.map((company) => ({ id: company.id, name: company.name })),
    units: response.businessUnits.map((unit) => ({
      id: unit.id,
      name: unit.name,
      kind: unit.parentUnitId ? 'outlet' : 'unit',
      industry: unit.industry,
      companyId: unit.legalEntityId,
      parentUnitId: unit.parentUnitId ?? undefined,
      city: unit.city ?? undefined,
      address: unit.address ?? undefined,
      businessDay: businessDayOf(unit.businessDayStartHour),
      departments: [],
      employees: employees.get(unit.id) ?? 0,
      facts: [],
    })),
  }
}

/** How many active staff members are assigned to a unit. The list is paged; a venue's staff is normally one page. */
async function countStaff(unitId: string): Promise<number> {
  let count = 0
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ businessUnitId: unitId, limit: '200' })
    if (cursor) query.set('cursor', cursor)
    const page: StaffPageResponse = await apiGet<StaffPageResponse>(`/v1/staff?${query.toString()}`)
    count += page.staff.length
    cursor = page.nextCursor
  } while (cursor !== null)
  return count
}

/** The organization with what Administration shows about each unit: industry, address, business day, staff. */
export async function getOrganizationDetail(): Promise<OrganizationDetailView> {
  const response = await apiGet<OrganizationResponse>('/v1/organization')
  const counts = await Promise.all(response.businessUnits.map(async (unit) => [unit.id, await countStaff(unit.id)] as const))
  return organizationDetailOf(response, new Map(counts))
}
