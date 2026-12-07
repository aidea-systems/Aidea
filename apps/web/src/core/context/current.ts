import { useEffect, useMemo } from 'react'
import { useLocation } from 'react-router'

import { usePacks, type IndustryPack } from '@/core/packs'
import type { AccentToken } from '@/design/tokens/accent'

import { useOrg } from './OrgProvider'
import { isUnitNode, type OrgIndex, type OrgNodeView } from './organization'

export type ContextKind = 'group' | 'company' | 'unit' | 'admin'

export interface CurrentContext {
  kind: ContextKind
  /** The selected node. The group for the group layer and administration. */
  node: OrgNodeView
  /** Set when a unit or outlet is selected. */
  pack?: IndustryPack
  accent: AccentToken
}

/**
 * The context is read from the URL, never stored, so deep links and reloads
 * always agree with what is on screen (spec 5.4).
 */
export function resolveContext(org: OrgIndex, pathname: string): Omit<CurrentContext, 'pack'> & { unit?: OrgNodeView } {
  const [, first, second, third] = pathname.split('/')
  if (first === 'unit' && second) {
    const node = org.byId.get(decodeURIComponent(second))
    if (isUnitNode(node)) return { kind: 'unit', node, unit: node, accent: node.industry }
  }
  if (first === 'group' && second === 'companies' && third) {
    const node = org.byId.get(decodeURIComponent(third))
    if (node?.kind === 'company') return { kind: 'company', node, accent: 'group' }
  }
  if (first === 'admin') return { kind: 'admin', node: org.root, accent: 'group' }
  return { kind: 'group', node: org.root, accent: 'group' }
}

export function useCurrentContext(): CurrentContext {
  const org = useOrg()
  const packs = usePacks()
  const { pathname } = useLocation()
  return useMemo(() => {
    const { unit, ...context } = resolveContext(org, pathname)
    const pack = unit?.industry ? packs[unit.industry] : undefined
    return { ...context, pack, accent: pack?.accent ?? context.accent }
  }, [org, packs, pathname])
}

/** Recolours the whole application, overlays included, by setting data-accent on <html>. */
export function useAccentSync(accent: AccentToken) {
  useEffect(() => {
    document.documentElement.dataset.accent = accent
    return () => {
      document.documentElement.dataset.accent = 'group'
    }
  }, [accent])
}
