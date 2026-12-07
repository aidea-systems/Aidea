import type { IndustryPack, NavGroupId } from '@/core/packs'

import { HOME_MODULE } from './store'

/** One module of an application: what Administration > Modules switches on and off. */
export interface ModuleEntry {
  /** Module slug: the unit of entitlement (spec 5.3, filter 2). */
  module: string
  label: string
  /** The navigation group its first screen sits in. */
  groupId: NavGroupId
  groupLabel: string
  /** The navigation items that come and go with it. */
  items: { id: string; label: string }[]
}

/** Modules with more than one screen take a name of their own. */
const MODULE_LABELS: Record<string, string> = {
  team: 'Team',
  procurement: 'Procurement and suppliers',
}

/**
 * Every module a pack offers, in navigation order. The home screen is not a
 * module and is left out: it cannot be switched off.
 */
export function modulesOfPack(pack: IndustryPack): ModuleEntry[] {
  const entries = new Map<string, ModuleEntry>()
  for (const group of pack.navigation) {
    for (const item of group.items) {
      if (item.module === HOME_MODULE) continue
      const entry = entries.get(item.module)
      if (entry) entry.items.push({ id: item.id, label: item.label })
      else {
        entries.set(item.module, {
          module: item.module,
          label: MODULE_LABELS[item.module] ?? item.label,
          groupId: group.id,
          groupLabel: group.label,
          items: [{ id: item.id, label: item.label }],
        })
      }
    }
  }
  return [...entries.values()]
}
