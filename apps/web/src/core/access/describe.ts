import type { OrgNodeKind } from '@/data/repositories'

import { roleById } from './roles'
import type { Grant } from './types'

export const roleLabel = (roleId: string) => roleById(roleId)?.label ?? roleId

/** "Role at place" (spec 8.8): "General Manager at Hotel Navela and its outlets". */
export function describeGrant(grant: Grant, placeName: string): string {
  return `${roleLabel(grant.roleId)} at ${placeName}${grant.withOutlets ? ' and its outlets' : ''}`
}

/** What a grant at a place of this kind reaches, in words (see grantApplies). */
export function grantReach(grant: Grant, placeKind: OrgNodeKind): string {
  if (placeKind === 'group') return 'Every company and unit'
  if (placeKind === 'company') return 'Every unit of the company'
  if (placeKind === 'outlet') return 'This outlet only'
  return grant.withOutlets ? 'The unit and its outlets' : 'This unit only'
}
