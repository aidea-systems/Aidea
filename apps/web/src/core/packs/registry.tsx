import { createContext, useContext, type ReactNode } from 'react'

import type { PackRegistry } from './types'

/**
 * core may not import apps (spec 3.1 rule 4), so the packs are handed in from
 * the composition root (src/app) and read from context.
 */
const PackContext = createContext<PackRegistry | null>(null)

export function PackProvider({ packs, children }: { packs: PackRegistry; children: ReactNode }) {
  return <PackContext.Provider value={packs}>{children}</PackContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function usePacks(): PackRegistry {
  const packs = useContext(PackContext)
  if (!packs) throw new Error('usePacks must be used inside <PackProvider>')
  return packs
}
