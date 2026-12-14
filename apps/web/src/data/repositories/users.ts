import { apiGet, apiPatch, apiPost } from '../api/http'
import type { MeResponse, OrganizationResponse, StaffPageResponse, UserGrantResponse, UserNamesResponse, UserResponse, UsersResponse } from '../api/types'
import { withSentences } from './errors'
import { getSession, type SessionView } from './session'

export interface PersonaGrantView {
  /** A role template of core/access. */
  roleId: string
  /** Organization node id. */
  at: string
  withOutlets?: boolean
}

/** A user as the shell knows them: who they are and where they hold which role. */
export interface PersonaView {
  id: string
  label: string
  name: string
  summary: string
  grants: PersonaGrantView[]
  landing: { kind: 'group' } | { kind: 'unit'; unitId: string; path: string }
  device?: 'phone'
}

/**
 * What each role of the server is called. The names are those of the role
 * templates in core/access (which this layer does not import, because
 * core/access loads its personas from here); `till-device` is the one role
 * the templates do not have, the account a till's tablet is signed in with.
 */
const ROLE_LABELS: Readonly<Record<string, string>> = {
  owner: 'Owner',
  finance: 'Finance',
  'general-manager': 'General Manager',
  'unit-manager': 'Manager',
  'venue-manager': 'Venue Manager',
  'front-office': 'Front office',
  housekeeping: 'Housekeeping',
  'till-device': 'Till device',
}

const roleLabel = (roleId: string): string => ROLE_LABELS[roleId] ?? 'Unknown role'

/**
 * The signed-in user, as the one persona of this app: who they are and the
 * roles the server says they hold (GET /v1/me). The access rules of
 * core/access decide from these grants what is shown; the server decides
 * from the same grants what is allowed.
 *
 * The landing is always the group. Someone who may not open it is taken by
 * the access rules to the first screen their role does open.
 */
export function personaOf(session: SessionView, me: MeResponse, organization: OrganizationResponse): PersonaView {
  const placeName = (id: string): string =>
    id === organization.group.id
      ? organization.group.name
      : (organization.legalEntities.find((entry) => entry.id === id)?.name ?? organization.businessUnits.find((entry) => entry.id === id)?.name ?? 'a place that is not shown')
  const described = me.grants.map((grant) => `${roleLabel(grant.roleId)} at ${placeName(grant.at)}${grant.withOutlets ? ' and its outlets' : ''}`)
  const first = me.grants[0]
  return {
    id: session.userId,
    label: first ? roleLabel(first.roleId) : 'No role',
    name: me.name ?? session.email ?? 'Signed in',
    summary: described.length > 0 ? described.join('; ') : 'No role in this organization',
    grants: me.grants.map((grant) => (grant.withOutlets ? { roleId: grant.roleId, at: grant.at, withOutlets: true } : { roleId: grant.roleId, at: grant.at })),
    landing: { kind: 'group' },
  }
}

/** The people this browser can act as: the signed-in user, and nobody else. */
export async function listPersonas(): Promise<PersonaView[]> {
  const session = await getSession()
  if (!session) return []
  const [me, organization] = await Promise.all([apiGet<MeResponse>('/v1/me'), apiGet<OrganizationResponse>('/v1/organization')])
  return [personaOf(session, me, organization)]
}

/* ---------- Administration, Users and roles (spec 8.8) ---------- */

/** A role a user holds at a place, as the Users screen lists and takes it back. */
export interface UserGrantView extends PersonaGrantView {
  /** The grant's own id: what "Take back" names. */
  id: string
}

/** A user as Administration lists them: who they are and what they hold where. */
export interface UserAccountView {
  id: string
  /** What to call them: the name an owner gave, else the address they were added with. */
  name: string
  /** The name an owner gave, when there is one: what the rename form starts from. */
  givenName?: string
  /** The address they were added with. Absent for someone who was here before addresses were kept. */
  email?: string
  grants: UserGrantView[]
  /** The staff member this user is, when an owner has said so. */
  staffMember?: { id: string; name: string }
}

export interface UsersView {
  users: UserAccountView[]
  /** The roles that can be handed out, in the order to offer them. */
  roleIds: string[]
}

const grantViewOf = (grant: UserGrantResponse): UserGrantView => (grant.withOutlets ? { id: grant.id, roleId: grant.roleId, at: grant.at, withOutlets: true } : { id: grant.id, roleId: grant.roleId, at: grant.at })

export function userAccountViewOf(user: UserResponse): UserAccountView {
  return {
    id: user.userId,
    name: user.name ?? user.email ?? 'Unnamed user',
    ...(user.name === null ? {} : { givenName: user.name }),
    ...(user.email === null ? {} : { email: user.email }),
    grants: user.grants.map(grantViewOf),
    ...(user.staffMember === null ? {} : { staffMember: user.staffMember }),
  }
}

export const usersViewOf = (answer: UsersResponse): UsersView => ({ users: answer.users.map(userAccountViewOf), roleIds: answer.roles })

/** Every user of the organization with what they hold. For an owner. */
export function listUsers(): Promise<UsersView> {
  return apiGet<UsersResponse>('/v1/users').then(usersViewOf)
}

/** What to say when a change on the Users screen is refused. The codes are the API's (routes/org/users). */
const USER_REFUSALS = {
  user_not_found: 'This person is no longer a user of the organization. Close this and look at the list again.',
  unknown_role: 'That role cannot be handed out.',
  place_not_found: 'That place is no longer in the organization.',
  PlaceInactive: 'That place is closed. A role cannot be handed out at a closed company or venue.',
  OutletHasNoOutlets: 'An outlet has no outlets of its own. Hand the role out at the outlet itself.',
  RoleAlreadyHeldWithOtherReach: 'They already hold this role there, with the other answer to "and its outlets". Take that one back first.',
  grant_not_found: 'That role had already been taken back.',
  LastAccessManager: 'This is the last owner. Make someone else an owner first, or nobody could hand out a role.',
  staff_member_not_found: 'That staff member is no longer active.',
  StaffMemberAlreadyLinked: 'That staff member is already another user.',
  invalid_body: 'That could not be saved as it was written.',
} as const

/** Where a role is handed out: a node of the organization tree and, for a venue, whether its outlets come with it. */
export interface GrantPlaceInput {
  kind: 'group' | 'company' | 'unit'
  /** The node's id. Not needed for the group. */
  id: string
  withOutlets: boolean
}

/** Hand a role out. The person holds it from their next request. */
export function grantUserRole(userId: string, roleId: string, place: GrantPlaceInput): Promise<UserGrantView> {
  const at = place.kind === 'group' ? { kind: 'group' } : place.kind === 'company' ? { kind: 'company', legalEntityId: place.id } : { kind: 'unit', businessUnitId: place.id, withOutlets: place.withOutlets }
  return withSentences(() => apiPost<UserGrantResponse>(`/v1/users/${encodeURIComponent(userId)}/grants`, { roleId, at }), USER_REFUSALS).then(grantViewOf)
}

/** Take a role back. It stops working at the person's next request. */
export function revokeUserGrant(grantId: string): Promise<void> {
  return withSentences(() => apiPost<UserGrantResponse>(`/v1/access-grants/${encodeURIComponent(grantId)}/revoke`, {}), USER_REFUSALS).then(() => undefined)
}

/** Give a user a name, or take it away with null: the address they were added with is shown instead. */
export function renameUser(userId: string, name: string | null): Promise<UserAccountView> {
  return withSentences(() => apiPatch<UserResponse>(`/v1/users/${encodeURIComponent(userId)}`, { name }), USER_REFUSALS).then(userAccountViewOf)
}

/** Say which staff member a user is, or with null that they are none. */
export function linkUserToStaff(userId: string, staffMemberId: string | null): Promise<UserAccountView> {
  return withSentences(() => apiPatch<UserResponse>(`/v1/users/${encodeURIComponent(userId)}`, { staffMemberId }), USER_REFUSALS).then(userAccountViewOf)
}

/** Every active staff member, by name: who a user can be said to be. For an owner. */
export async function listStaffChoices(): Promise<{ id: string; name: string }[]> {
  const staff: { id: string; name: string }[] = []
  let cursor: string | null = null
  // An organization has tens of people; the limit is against a cursor that never ends.
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({ limit: '200' })
    if (cursor !== null) query.set('cursor', cursor)
    const answer: StaffPageResponse = await apiGet<StaffPageResponse>(`/v1/staff?${query.toString()}`)
    staff.push(...answer.staff.map((member) => ({ id: member.id, name: member.name })))
    if (answer.nextCursor === null) break
    cursor = answer.nextCursor
  }
  return staff
}

/**
 * The name of each user by their id, for a history that says who made a
 * change. A user nobody has named is left out: the screen then says so in its
 * own words.
 */
export async function getUserNames(): Promise<Record<string, string>> {
  const answer = await apiGet<UserNamesResponse>('/v1/user-names')
  return Object.fromEntries(answer.users.flatMap((user) => (user.name === null ? [] : [[user.userId, user.name] as const])))
}
