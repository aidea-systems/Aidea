import { getSession, onSessionChanged, type SessionView } from '@web/data/repositories/session'
import { useEffect, useState } from 'react'

/**
 * Is this tablet signed in? The tablet works under one account of the
 * organization, signed in once with email and password (the same sign-in as
 * apps/web, through the same file). Staff identify themselves afterwards with
 * a PIN; that is a separate thing and lives in state/device.ts.
 */
export type TabletSession = { status: 'loading' } | { status: 'signed-out' } | { status: 'signed-in'; session: SessionView }

export function useTabletSession(): TabletSession {
  const [state, setState] = useState<TabletSession>({ status: 'loading' })

  useEffect(() => {
    let stopped = false
    const show = (session: SessionView | null) => {
      if (!stopped) setState(session ? { status: 'signed-in', session } : { status: 'signed-out' })
    }
    void getSession().then(show, () => show(null))
    // Also when it happens elsewhere: the token expiring, or a sign-out in another tab.
    const stop = onSessionChanged(show)
    return () => {
      stopped = true
      stop()
    }
  }, [])

  return state
}
