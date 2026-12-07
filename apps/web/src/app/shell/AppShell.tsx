import { Navigate, Outlet } from 'react-router'

import { PersonasProvider, usePersonasQuery, useSessionStatus } from '@/core/access'
import { OrgProvider, useAccentSync, useCurrentContext, useOrganizationQuery } from '@/core/context'
import { describeFailure, signOut } from '@/data/repositories'
import { ErrorState, LoadingRegion, Skeleton, SkeletonText } from '@/design/patterns'
import { Button } from '@/design/ui/button'

import { BottomTabBar } from './BottomTabBar'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'

function ShellFrame() {
  const context = useCurrentContext()
  useAccentSync(context.accent)

  return (
    <div data-slot="app-shell" data-context={context.kind} className="flex h-dvh flex-col bg-background">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-medium"
      >
        Skip to content
      </a>
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 overflow-y-auto outline-none">
          {/* Content: max 1440 px, gutter 24 px on desktop and 16 px on phone (spec 4.2, 4.3) */}
          <div className="mx-auto w-full max-w-[1440px] px-4 py-6 max-md:pb-24 md:px-6">
            <Outlet />
          </div>
        </main>
      </div>
      <BottomTabBar />
    </div>
  )
}

/** Shown while the session, the organization and the user load: the shell needs all three before it can draw anything honest. */
function ShellSkeleton() {
  return (
    <LoadingRegion label="Loading AIDEA HoReCa" className="flex h-dvh flex-col bg-background">
      <div className="flex h-14 items-center gap-3 border-b border-border bg-surface px-4">
        <Skeleton className="h-8 w-44" />
        <Skeleton className="ml-auto h-8 w-24" />
        <Skeleton className="size-8 rounded-full" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="w-60 space-y-3 border-r border-border bg-surface p-4 max-xl:w-16 max-md:hidden">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-6 w-full" />
          ))}
        </div>
        <div className="flex-1 space-y-4 p-6">
          <Skeleton className="h-7 w-48" />
          <SkeletonText lines={4} className="max-w-xl" />
        </div>
      </div>
    </LoadingRegion>
  )
}

/** The shell for someone who is signed in. Nothing is asked of the server before that. */
function SignedInShell() {
  const query = useOrganizationQuery()
  const personas = usePersonasQuery()

  if (query.isPending || personas.isPending) return <ShellSkeleton />
  if (query.isError || personas.isError || personas.data.length === 0) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center bg-background">
        <ErrorState
          title="The organization could not be loaded"
          message={describeFailure(query.error ?? personas.error)}
          onRetry={() => {
            void query.refetch()
            void personas.refetch()
          }}
        />
        {/* The user menu is not there yet. Without this, an account that has no organization could not leave. */}
        <Button variant="ghost" onClick={() => void signOut().catch(() => {})}>
          Sign out
        </Button>
      </div>
    )
  }

  return (
    <PersonasProvider personas={personas.data}>
      <OrgProvider org={query.data}>
        <ShellFrame />
      </OrgProvider>
    </PersonasProvider>
  )
}

export function AppShell() {
  const status = useSessionStatus()

  // The stored session is still being read: wait, so a signed-in user is not shown the sign-in screen first.
  if (status === 'loading') return <ShellSkeleton />
  // Nobody is signed in: the application starts at the sign-in screen (spec 8.1).
  if (status === 'signed-out') return <Navigate to="/login" replace />
  return <SignedInShell />
}
