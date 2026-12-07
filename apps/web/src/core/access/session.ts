import { create } from 'zustand'

import { getSession, onSessionChanged, type SessionView } from '@/data/repositories'

import { usePersonas } from './personas'
import type { Persona } from './types'

/** 'loading' until the browser's stored session has been read: the shell waits and does not flash the sign-in screen. */
export type SessionStatus = 'loading' | 'signed-out' | 'signed-in'

interface SessionState {
  status: SessionStatus
  session: SessionView | null
}

/**
 * Who is signed in. The session itself is kept by the sign-in client (in the
 * browser, renewed before it expires); this store mirrors it so that
 * components can react to it.
 */
export const useSessionStore = create<SessionState>()(() => ({ status: 'loading', session: null }))

const apply = (session: SessionView | null) => useSessionStore.setState({ status: session ? 'signed-in' : 'signed-out', session })

// Started once, when the application loads. A sign-in or sign-out in another tab arrives here too.
onSessionChanged(apply)
void getSession().then(apply, () => apply(null))

export const useSessionStatus = () => useSessionStore((state) => state.status)

/** Has anyone signed in? False while the stored session is still being read. */
export const useSignedIn = () => useSessionStore((state) => state.status === 'signed-in')

/**
 * The signed-in user as the access rules see them. There is one persona per
 * session: who it is and what they hold comes from the server.
 */
export function usePersona(): Persona {
  return usePersonas()[0]
}
