import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { useSessionStore } from '@/core/access'
import { PackProvider } from '@/core/packs'
import { forgetDeskOperators } from '@/data/repositories'
import { Toaster } from '@/design/ui/sonner'
import { TooltipProvider } from '@/design/ui/tooltip'

import { PACKS } from './packs'

/**
 * TanStack Query sits over the repositories, which ask the API. No retries: a
 * request that fails shows its error state at once, with a way to try again.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 },
  },
})

/**
 * Everything that was read belongs to the user who read it. When someone else
 * signs in, or the user signs out, it is thrown away, so one person's
 * organization is never shown to the next. So is whoever had logged in at a
 * reception desk to take payments.
 */
let cachedFor = useSessionStore.getState().session?.userId ?? null
useSessionStore.subscribe((state) => {
  const userId = state.session?.userId ?? null
  if (userId === cachedFor) return
  cachedFor = userId
  queryClient.clear()
  forgetDeskOperators()
})

export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <PackProvider packs={PACKS}>
        <TooltipProvider delayDuration={300}>
          {children}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </PackProvider>
    </QueryClientProvider>
  )
}
