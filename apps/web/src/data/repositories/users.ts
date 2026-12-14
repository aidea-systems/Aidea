import { apiGet } from '../api/http'
import type { MeResponse, OrganizationResponse } from '../api/types'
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
    name: session.email ?? 'Signed in',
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
