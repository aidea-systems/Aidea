import type { AccessScope } from '@/core/access/types'
import type { OrganizationView, OrgNodeView } from '@/data/repositories'

export type { OrgNodeView } from '@/data/repositories'

export interface OrgIndex {
  nodes: OrgNodeView[]
  root: OrgNodeView
  byId: Map<string, OrgNodeView>
  childrenOf: Map<string, OrgNodeView[]>
}

export function indexOrganization(view: OrganizationView): OrgIndex {
  const byId = new Map(view.nodes.map((node) => [node.id, node]))
  const childrenOf = new Map<string, OrgNodeView[]>()
  let root: OrgNodeView | undefined
  for (const node of view.nodes) {
    if (node.parentId === null) root = node
    else childrenOf.set(node.parentId, [...(childrenOf.get(node.parentId) ?? []), node])
  }
  if (!root) throw new Error('The organization has no group node')
  return { nodes: view.nodes, root, byId, childrenOf }
}

/** The access scope of a node: the node and the path down to it from the group. */
export function scopeOf(org: OrgIndex, nodeId: string): AccessScope | null {
  const path: AccessScope['path'] = []
  let node = org.byId.get(nodeId)
  if (!node) return null
  while (node) {
    path.unshift({ id: node.id, kind: node.kind })
    node = node.parentId ? org.byId.get(node.parentId) : undefined
  }
  return { nodeId, path }
}

export const isUnitNode = (node: OrgNodeView | undefined): node is OrgNodeView & { industry: NonNullable<OrgNodeView['industry']> } =>
  node !== undefined && (node.kind === 'unit' || node.kind === 'outlet') && node.industry !== undefined

/** "Hotel Navela" for a unit, "Hotel Navela · Navela Terrace" for an outlet. */
export function unitDisplayName(org: OrgIndex, node: OrgNodeView): string {
  if (node.kind !== 'outlet' || !node.parentId) return node.name
  const parent = org.byId.get(node.parentId)
  return parent ? `${parent.name} · ${node.name}` : node.name
}
