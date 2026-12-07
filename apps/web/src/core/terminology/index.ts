import { useCallback } from 'react'

import { useCurrentContext } from '@/core/context/current'
import type { TermKey, TermMap } from '@/core/packs'

/** Used in the group layer and administration, where no industry is selected. */
export const DEFAULT_TERMS: TermMap = {
  location: { one: 'Business unit', many: 'Business units' },
  person: { one: 'Guest', many: 'Guests' },
  item: { one: 'Item', many: 'Items' },
  utilization: { one: 'Utilization', many: 'Utilization' },
}

export interface TermOptions {
  /** Plural form. `count` decides it when given: 1 is singular. */
  plural?: boolean
  count?: number
  /** Lower-case, for use inside a sentence. */
  lower?: boolean
}

/** Shared screens never write "guest" or "customer": they ask the pack for the word. */
export function term(terms: TermMap, key: TermKey, options: TermOptions = {}): string {
  const plural = options.count !== undefined ? options.count !== 1 : options.plural === true
  const entry = terms[key] ?? DEFAULT_TERMS[key]
  const word = plural ? entry.many : entry.one
  return options.lower ? word.toLowerCase() : word
}

/** The words of the application that is open. */
export function useTerms(): (key: TermKey, options?: TermOptions) => string {
  const { pack } = useCurrentContext()
  const terms = pack?.terms ?? DEFAULT_TERMS
  return useCallback((key, options) => term(terms, key, options), [terms])
}
