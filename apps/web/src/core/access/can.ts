import { roleById } from './roles'
import type { AccessScope, Action, Grant, Persona, Resource, RoleTemplate } from './types'

const includes = <T,>(list: readonly T[] | '*', value: T): boolean => list === '*' || list.includes(value)

/**
 * Does a grant reach this node? A grant at the group or at a company covers
 * everything below it. A grant at a unit covers the unit, and its outlets only
 * when the grant says so ("General Manager at Hotel Navela and its outlets").
 */
export function grantApplies(grant: Grant, scope: AccessScope): boolean {
  if (grant.at === scope.nodeId) return true
  const holder = scope.path.find((entry) => entry.id === grant.at)
  if (!holder) return false
  return holder.kind === 'group' || holder.kind === 'company' || grant.withOutlets === true
}

function roleAllows(role: RoleTemplate, action: Action, resource: Resource): boolean {
  if (!includes(role.actions, action)) return false
  switch (resource.type) {
    case 'unit':
      return true
    case 'module':
      return (
        includes(role.modules, resource.module) &&
        (resource.category === undefined || includes(role.categories, resource.category))
      )
    case 'data':
      return includes(role.categories, resource.category)
    case 'group':
      return role.group?.includes(resource.screen) ?? false
    case 'admin':
      return role.admin?.includes(resource.screen) ?? false
  }
}

/** The roles a persona holds at a place. */
export function rolesAt(persona: Persona, scope: AccessScope): RoleTemplate[] {
  return persona.grants
    .filter((grant) => grantApplies(grant, scope))
    .map((grant) => roleById(grant.roleId))
    .filter((role): role is RoleTemplate => role !== undefined)
}

/**
 * The one access function (spec 6). Navigation, routes, search, notifications
 * and the assistant all call it. Leave `scope` out to ask "anywhere at all?".
 *
 * This simulates permissions in the browser to show the behaviour. Production
 * enforcement belongs on the server (spec 2.2).
 */
export function can(persona: Persona, action: Action, resource: Resource, scope?: AccessScope): boolean {
  return persona.grants.some((grant) => {
    const role = roleById(grant.roleId)
    if (!role) return false
    if (scope && !grantApplies(grant, scope)) return false
    return roleAllows(role, action, resource)
  })
}
