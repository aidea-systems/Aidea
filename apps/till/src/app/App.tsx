import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { signOut } from '@web/data/repositories/session'
import { useEffect, useRef } from 'react'

import { Counter } from '@/screens/Counter'
import { Setup } from '@/screens/Setup'
import { SignIn } from '@/screens/SignIn'
import { StaffLogin } from '@/screens/StaffLogin'
import { useDevice } from '@/state/device'
import { useTabletSession } from '@/state/tablet'
import { text } from '@/text'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
    // A sale or a close is sent once. Trying again is the person's decision, with the same request id.
    mutations: { retry: false },
  },
})

/**
 * The till app (ADR 0021): one tablet at the counter, one working day.
 *
 * There are no addresses and no router. What is on screen follows from four
 * facts, each asked in turn:
 *
 *   1. Is the tablet signed in?            no -> SignIn
 *   2. Does it know its venue and register? no -> Setup
 *   3. Is someone logged in at it?          no -> StaffLogin
 *   4. Then the Counter, which asks the fourth: does the register have an
 *      open shift?
 */
export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Till />
    </QueryClientProvider>
  )
}

function Till() {
  const tablet = useTabletSession()
  const client = useQueryClient()
  const venue = useDevice((state) => state.venue)
  const register = useDevice((state) => state.register)
  const staff = useDevice((state) => state.staff)
  const reset = useDevice((state) => state.reset)

  // Nothing read for one account is shown to the next.
  const userId = tablet.status === 'signed-in' ? tablet.session.userId : null
  const lastUserId = useRef<string | null>(null)
  useEffect(() => {
    if (userId === null) return
    if (lastUserId.current !== null && lastUserId.current !== userId) {
      reset()
      client.clear()
    }
    lastUserId.current = userId
  }, [userId, reset, client])

  const signOutTablet = () => {
    reset()
    client.clear()
    void signOut()
  }

  // The venue's industry gives the tablet its accent colour, as in the web app.
  const accent = venue?.industry ?? 'group'

  let screen
  if (tablet.status === 'loading') {
    screen = <p className="p-6 text-base text-muted-foreground">{text.loading}</p>
  } else if (tablet.status === 'signed-out') {
    screen = <SignIn />
  } else if (!venue || !register) {
    screen = <Setup onSignOut={signOutTablet} />
  } else if (!staff) {
    screen = <StaffLogin />
  } else {
    // A new person at the till starts from a fresh Counter: no receipt of the one before.
    screen = <Counter key={`${register.id}:${staff.staffMemberId}`} venue={venue} register={register} staff={staff} />
  }

  return (
    <div data-accent={accent} className="h-full text-foreground">
      {screen}
    </div>
  )
}
