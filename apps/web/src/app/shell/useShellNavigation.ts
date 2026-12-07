import { Blocks, Building2, ChartColumn, CornerLeftUp, LayoutDashboard, Network, Plug, TriangleAlert, UsersRound, type LucideIcon } from 'lucide-react'
import { useLocation } from 'react-router'

import { ADMIN_SCREEN_LABELS, GROUP_SCREEN_LABELS, useAccess, type AdminScreen, type GroupScreen } from '@/core/access'
import { CONTEXT_ICONS, isUnitNode, useCurrentContext, useOrg } from '@/core/context'
import { usePacks } from '@/core/packs'
import type { AccentToken } from '@/design/tokens/accent'

export interface ShellNavItem {
  id: string
  label: string
  href: string
  icon: LucideIcon
  active: boolean
  /** Set for links that leave the current application, so they can show its colour. */
  accent?: AccentToken
}

export interface ShellNavSection {
  id: string
  label: string
  items: ShellNavItem[]
}

const GROUP_ITEMS: { screen: Exclude<GroupScreen, 'company'>; href: string; icon: LucideIcon }[] = [
  { screen: 'portfolio', href: '/group', icon: LayoutDashboard },
  { screen: 'compare', href: '/group/compare', icon: ChartColumn },
  { screen: 'exceptions', href: '/group/exceptions', icon: TriangleAlert },
]

const ADMIN_ITEMS: { screen: AdminScreen; icon: LucideIcon }[] = [
  { screen: 'organization', icon: Network },
  { screen: 'users', icon: UsersRound },
  { screen: 'modules', icon: Blocks },
  { screen: 'integrations', icon: Plug },
]

/**
 * Everything the sidebar and the phone tab bar show, already filtered for the
 * persona: the six groups of the current context, outlets, then Administration
 * for those who may see it (spec 5.1).
 */
export function useShellNavigation(): { sections: ShellNavSection[]; admin: ShellNavSection | null } {
  const org = useOrg()
  const packs = usePacks()
  const access = useAccess()
  const context = useCurrentContext()
  const { pathname } = useLocation()

  const sections: ShellNavSection[] = []

  if (context.kind === 'unit') {
    const unit = context.node
    const subpath = pathname.replace(new RegExp(`^/unit/${unit.id}/?`), '')
    const activeId = access.navItemAt(unit.id, subpath)?.id
    for (const group of access.navigation(unit.id)) {
      sections.push({
        id: group.id,
        label: group.label,
        items: group.items.map((item) => ({
          id: item.id,
          label: item.label,
          href: item.path ? `/unit/${unit.id}/${item.path}` : `/unit/${unit.id}`,
          icon: item.icon,
          active: item.id === activeId,
        })),
      })
    }

    const linkTo = (node: (typeof org.nodes)[number], icon?: LucideIcon): ShellNavItem[] => {
      const href = access.unitLanding(node.id)
      if (!href || !isUnitNode(node)) return []
      const accent = packs[node.industry].accent
      return [{ id: node.id, label: node.name, href, icon: icon ?? CONTEXT_ICONS[accent], active: false, accent }]
    }

    // A hotel's restaurant and bar are outlets: they open the Restaurant and Cafe applications (spec 5.2).
    const outlets = access.outletsOf(unit.id).flatMap((outlet) => linkTo(outlet))
    if (outlets.length > 0) sections.push({ id: 'outlets', label: 'Outlets', items: outlets })

    const parent = unit.kind === 'outlet' && unit.parentId ? org.byId.get(unit.parentId) : undefined
    const back = parent ? linkTo(parent, CornerLeftUp) : []
    if (back.length > 0) sections.push({ id: 'parent', label: 'Part of', items: back })
  } else {
    const group = GROUP_ITEMS.filter((item) => access.canOpenGroup(item.screen)).map((item) => ({
      id: item.screen,
      label: GROUP_SCREEN_LABELS[item.screen],
      href: item.href,
      icon: item.icon,
      active: item.href === '/group' ? pathname === '/group' : pathname.startsWith(item.href),
    }))
    if (group.length > 0) sections.push({ id: 'group', label: 'Group', items: group })

    const companies = org.nodes
      .filter((node) => node.kind === 'company' && access.canOpenGroup('company', node.id))
      .map((node) => ({
        id: node.id,
        label: node.name,
        href: `/group/companies/${node.id}`,
        icon: Building2,
        active: pathname === `/group/companies/${node.id}`,
      }))
    if (companies.length > 0) sections.push({ id: 'companies', label: 'Companies', items: companies })
  }

  const adminItems = ADMIN_ITEMS.filter((item) => access.canOpenAdmin(item.screen)).map((item) => ({
    id: `admin-${item.screen}`,
    label: ADMIN_SCREEN_LABELS[item.screen],
    href: `/admin/${item.screen}`,
    icon: item.icon,
    active: pathname.startsWith(`/admin/${item.screen}`),
  }))

  return {
    sections,
    admin: adminItems.length > 0 ? { id: 'admin', label: 'Administration', items: adminItems } : null,
  }
}
