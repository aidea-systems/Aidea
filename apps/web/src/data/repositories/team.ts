import { apiGet, apiPatch, apiPost } from '../api/http'
import type { StaffMemberResponse, VenueStaffResponse } from '../api/types'

import { withSentences } from './errors'

/**
 * The Employees screen (spec 8.3), on the staff records of the server: who
 * works at a venue, where else they work, and what they may do at a till or
 * a desk beyond what everyone may.
 *
 * The original's employee records carry a department, a job title, the kind
 * of employment, hours, a next shift, contact details and a labour cost.
 * The server records none of those, so the view has none of them.
 *
 * Reading the venue's staff is the owner's and the venue's managers' (ADR
 * 0026, decision 6 as amended): it never carries the OIB, only whether one
 * is on record. Everything that changes a staff member is the owner's.
 */

/** What a staff member may do beyond what everyone logged in may (the server's closed list). */
export type StaffPermission = 'cancel-receipts' | 'take-back-cash'
export const STAFF_PERMISSIONS: readonly StaffPermission[] = ['cancel-receipts', 'take-back-cash']

/** How the screens name each permission. */
export const STAFF_PERMISSION_LABELS: Readonly<Record<StaffPermission, string>> = {
  'cancel-receipts': 'May cancel receipts',
  'take-back-cash': 'May take back cash movements',
}

const isPermission = (value: string): value is StaffPermission => (STAFF_PERMISSIONS as readonly string[]).includes(value)

/** One person who works at the venue. */
export interface EmployeeView {
  id: string
  name: string
  /** Without an OIB a person cannot issue a receipt: the law puts it on every one. */
  hasOib: boolean
  /** Every venue they work at, this one among them. */
  unitIds: string[]
  permissions: StaffPermission[]
  isActive: boolean
}

const unitPath = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}`

/** The venue's staff, by name; the deactivated too when asked. */
export async function listEmployees(unitId: string, includeInactive = false): Promise<EmployeeView[]> {
  const answer = await apiGet<VenueStaffResponse>(`${unitPath(unitId)}/staff${includeInactive ? '?includeInactive=true' : ''}`)
  return answer.staff.map((member) => ({
    id: member.id,
    name: member.name,
    hasOib: member.hasOib,
    unitIds: member.businessUnitIds,
    permissions: member.permissions.filter(isPermission),
    isActive: member.isActive,
  }))
}

/** A staff member as the owner edits them: with the OIB. */
export interface StaffRecordView {
  id: string
  name: string
  oib: string | null
  unitIds: string[]
  permissions: StaffPermission[]
  isActive: boolean
}

const recordOf = (member: StaffMemberResponse): StaffRecordView => ({
  id: member.id,
  name: member.name,
  oib: member.oib,
  unitIds: member.businessUnitIds,
  permissions: member.permissions.filter(isPermission),
  isActive: member.isActive,
})

/** What to say when a change to a staff member is refused. The codes are org's (apps/api, routes/org/staff). */
const REFUSALS = {
  StaffNameAlreadyExists: 'Someone of that name is already on staff. Add something that tells them apart, such as a surname.',
  StaffOibAlreadyExists: 'Someone with that OIB is already on staff.',
  CannotUpdateInactiveStaffMember: 'This person is deactivated. Reactivate them to change their record.',
  invalid_oib: 'That is not a valid OIB: eleven digits with the right check digit.',
  invalid_pin: 'A PIN is 4 to 8 digits.',
  BusinessUnitInactive: 'One of the venues is closed, so nobody can be assigned to it.',
  business_unit_not_found: 'One of the venues no longer exists.',
  staff_member_not_found: 'This person is no longer on staff here.',
} as const

const staffPath = (id: string) => `/v1/staff/${encodeURIComponent(id)}`

/** One staff member with the OIB. The owner's. */
export const getStaffRecord = async (id: string): Promise<StaffRecordView> => recordOf(await apiGet<StaffMemberResponse>(staffPath(id)))

/** Someone new on staff. A PIN is required; the permissions are none unless given. */
export const addEmployee = async (input: { name: string; oib: string | null; pin: string; unitIds: string[]; permissions: StaffPermission[] }): Promise<StaffRecordView> =>
  recordOf(
    await withSentences(
      () =>
        apiPost<StaffMemberResponse>('/v1/staff', {
          name: input.name,
          pin: input.pin,
          businessUnitIds: input.unitIds,
          permissions: input.permissions,
          ...(input.oib === null ? {} : { oib: input.oib }),
        }),
      REFUSALS,
    ),
  )

/** A change to a record: only the fields given. `oib: null` takes it off; `unitIds` and `permissions` are the whole lists. */
export const updateEmployee = async (id: string, change: Partial<{ name: string; oib: string | null; unitIds: string[]; permissions: StaffPermission[] }>): Promise<StaffRecordView> =>
  recordOf(
    await withSentences(
      () =>
        apiPatch<StaffMemberResponse>(staffPath(id), {
          ...(change.name === undefined ? {} : { name: change.name }),
          ...(change.oib === undefined ? {} : { oib: change.oib }),
          ...(change.unitIds === undefined ? {} : { businessUnitIds: change.unitIds }),
          ...(change.permissions === undefined ? {} : { permissions: change.permissions }),
        }),
      REFUSALS,
    ),
  )

/** A new PIN. The person's open log-ins end with it. */
export const setEmployeePin = async (id: string, pin: string): Promise<void> => {
  await withSentences(() => apiPost(`${staffPath(id)}/pin`, { pin }), REFUSALS)
}

/** Take someone off staff, or put them back. Their record stays. */
export const setEmployeeActive = async (id: string, active: boolean): Promise<StaffRecordView> =>
  recordOf(await withSentences(() => apiPost<StaffMemberResponse>(`${staffPath(id)}/${active ? 'reactivate' : 'deactivate'}`, {}), REFUSALS))
