import type { Session } from '@supabase/supabase-js'

import { ApiError, NotSignedInError } from '../api/http'
import { backendConfigured, BackendNotConfiguredError, supabase } from '../api/supabase'

/**
 * Who is signed in. Sign-in is real: email and password are checked by
 * Supabase Auth, and the API accepts only the token that comes back.
 *
 * The password goes to Supabase and nowhere else: it is not stored, logged or
 * put in an error.
 */

export interface SessionView {
  userId: string
  /** null for an account without an email address. */
  email: string | null
}

const viewOf = (session: Session | null): SessionView | null =>
  session ? { userId: session.user.id, email: session.user.email ?? null } : null

/** Can this page reach its backend at all? False when it was started without its settings. */
export const isBackendConfigured = (): boolean => backendConfigured()

/** The session kept in this browser, if there is one. null when nobody is signed in. */
export async function getSession(): Promise<SessionView | null> {
  if (!backendConfigured()) return null
  const { data } = await supabase().auth.getSession()
  return viewOf(data.session)
}

/** Tells the listener whenever someone signs in or out, also in another tab. Returns how to stop listening. */
export function onSessionChanged(listener: (session: SessionView | null) => void): () => void {
  if (!backendConfigured()) return () => {}
  const { data } = supabase().auth.onAuthStateChange((_event, session) => listener(viewOf(session)))
  return () => data.subscription.unsubscribe()
}

/** Why a sign-in failed. For a caller that words the failure itself: the till, which speaks another language. */
export type SignInFailure = 'not_set_up' | 'unreachable' | 'refused' | 'incomplete'

/** Thrown when sign-in fails. The message is written for the person at the form. */
export class SignInError extends Error {
  readonly reason: SignInFailure

  constructor(reason: SignInFailure, message: string) {
    super(message)
    this.name = 'SignInError'
    this.reason = reason
  }
}

export async function signIn(email: string, password: string): Promise<SessionView> {
  if (!backendConfigured()) throw new SignInError('not_set_up', 'Sign-in is not set up on this page.')
  let result
  try {
    result = await supabase().auth.signInWithPassword({ email, password })
  } catch {
    throw new SignInError('unreachable', 'The sign-in service could not be reached. Check the connection and try again.')
  }
  if (result.error) {
    // One message for a wrong email and a wrong password: which of the two it was is not said.
    const refused = result.error.status !== undefined && result.error.status >= 400 && result.error.status < 500
    throw refused
      ? new SignInError('refused', 'The email or the password is not right.')
      : new SignInError('unreachable', 'The sign-in service could not be reached. Check the connection and try again.')
  }
  const session = viewOf(result.data.session)
  if (!session) throw new SignInError('incomplete', 'Sign-in did not complete. Try again.')
  return session
}

/** Ends the session in this browser and on the server. */
export async function signOut(): Promise<void> {
  if (!backendConfigured()) return
  await supabase().auth.signOut()
}

/**
 * What to tell the person when a read fails. Most failures get one calm
 * sentence; the few that have a cause they can act on name it.
 */
export function describeFailure(error: unknown): string {
  if (error instanceof BackendNotConfiguredError) return 'This page was started without its sign-in settings. Ask whoever set it up.'
  if (error instanceof NotSignedInError) return 'Your session has ended. Sign in again.'
  if (error instanceof ApiError) {
    if (error.code === 'tenant_required') return 'This account belongs to more than one organization. Choosing between them is not available yet.'
    if (error.code === 'not_permitted') return 'This account can sign in but holds no role in the organization yet. Ask an owner to give it one.'
    if (error.status === 403) return 'This account has no access to an organization.'
  }
  return 'Nothing was lost. Try again.'
}
