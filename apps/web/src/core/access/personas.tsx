import { useQuery } from '@tanstack/react-query'
import { createContext, useContext, type ReactNode } from 'react'

import { listPersonas } from '@/data/repositories'

import type { Persona } from './types'

/**
 * The demo personas (spec 6) come from the sample data, like everything else.
 * The shell loads them once and provides them; nothing in core names a persona.
 */
const PersonasContext = createContext<Persona[] | null>(null)

// eslint-disable-next-line react-refresh/only-export-components
export function usePersonasQuery() {
  return useQuery({ queryKey: ['personas'], queryFn: listPersonas, staleTime: Infinity })
}

export function PersonasProvider({ personas, children }: { personas: Persona[]; children: ReactNode }) {
  return <PersonasContext.Provider value={personas}>{children}</PersonasContext.Provider>
}

/** The loaded personas, in the order the switcher lists them. */
// eslint-disable-next-line react-refresh/only-export-components
export function usePersonas(): Persona[] {
  const personas = useContext(PersonasContext)
  if (!personas) throw new Error('usePersonas must be used inside the application shell')
  return personas
}

/** The persona with this id; the first one when the id is unknown or nobody has been chosen yet. */
// eslint-disable-next-line react-refresh/only-export-components
export const personaById = (personas: Persona[], id: string | null): Persona => personas.find((persona) => persona.id === id) ?? personas[0]
