import { unitHref, useAccess, type Access, type Action, type DataCategory } from '@/core/access'
import { unitDisplayName, useCurrentContext, useOrg } from '@/core/context'
import type { IndustryPack } from '@/core/packs'
import { useTerms } from '@/core/terminology'

export interface UnitContext {
  unitId: string
  /** "Mlin Jarun"; an outlet carries the unit it belongs to in front: "Navela · Lobby Bar". */
  unitName: string
  /** The application the unit runs. A module reads its words and metric catalogue from it, never its identity. */
  pack: IndustryPack
  access: Access
  /** The name of the person signed in, for "counted by" and "approved by". */
  userName: string
  userId: string
  /** The words of the application: t('person') is "Guest" or "Customer". */
  t: ReturnType<typeof useTerms>
  /** What the application calls the screen at a path: its navigation label ("Customers" for guests). */
  labelOf: (path: string, fallback: string) => string
  /** A link to another screen of the unit, or null when the reader may not open it. */
  linkTo: (path: string, search?: Record<string, string>) => string | null
  /** May the reader do this in a module here? An action they may not take is absent, not greyed. */
  may: (action: Action, module: string) => boolean
  /** May the reader see data of this category here? */
  sees: (category: DataCategory) => boolean
}

/** The unit a module screen is open in. Modules are only ever mounted under /unit/:unitId. */
export function useUnit(): UnitContext {
  const { node, pack } = useCurrentContext()
  const org = useOrg()
  const access = useAccess()
  const t = useTerms()
  if (!pack) throw new Error('A module screen was opened outside a business unit.')
  return {
    unitId: node.id,
    unitName: unitDisplayName(org, node),
    pack,
    access,
    userName: access.persona.name,
    userId: access.persona.id,
    t,
    labelOf: (path, fallback) => access.navItemAt(node.id, path)?.label ?? fallback,
    linkTo: (path, search) => {
      if (!access.canOpenUnitPath(node.id, path)) return null
      const query = search ? `?${new URLSearchParams(search).toString()}` : ''
      return `${unitHref(node.id, path)}${query}`
    },
    may: (action, module) => access.can(action, { type: 'module', module }, node.id),
    sees: (category) => access.canSee(category, node.id),
  }
}
