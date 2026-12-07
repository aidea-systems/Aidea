import { apiGet } from '../api/http'
import type { OrganizationResponse } from '../api/types'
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
 * The signed-in user, as the one persona of this app.
 *
 * The server has no roles yet: whoever may sign in to an organization may see
 * all of it. Until roles exist, every signed-in user is therefore the Owner at
 * the group. When they arrive, the grants come from the server and this
 * function is where they are read.
 */
export function ownerPersonaOf(session: SessionView, group: { id: string; name: string }): PersonaView {
  return {
    id: session.userId,
    label: 'Owner',
    name: session.email ?? 'Signed in',
    summary: `Owner at ${group.name}`,
    grants: [{ roleId: 'owner', at: group.id }],
    landing: { kind: 'group' },
  }
}

/** The people this browser can act as: the signed-in user, and nobody else. */
export async function listPersonas(): Promise<PersonaView[]> {
  const session = await getSession()
  if (!session) return []
  const organization = await apiGet<OrganizationResponse>('/v1/organization')
  return [ownerPersonaOf(session, organization.group)]
}
