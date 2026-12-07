import { RefreshCw } from 'lucide-react'
import { Link, useRouteError } from 'react-router'

import { ErrorState } from '@/design/patterns'
import { Button } from '@/design/ui/button'

/**
 * Error boundary for routes. Used twice: inside the shell, so a broken screen
 * leaves navigation usable, and around the shell as the last resort.
 */
export function RouteError({ standalone = false }: { standalone?: boolean }) {
  const error = useRouteError()
  const detail = error instanceof Error ? error.message : undefined

  const body = (
    <div data-slot="route-error" className="flex flex-col items-center">
      <ErrorState
        title="Something went wrong on this screen"
        message="The rest of the application is still working. Reload the screen, or go back to your home screen."
      />
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => window.location.reload()}>
          <RefreshCw aria-hidden />
          Reload
        </Button>
        <Button asChild>
          <Link to="/">Go to your home screen</Link>
        </Button>
      </div>
      {import.meta.env.DEV && detail ? (
        <pre className="mt-6 max-w-full overflow-x-auto rounded-lg bg-surface-muted p-3 text-xs text-muted-foreground">{detail}</pre>
      ) : null}
    </div>
  )

  return standalone ? <div className="flex min-h-dvh items-center justify-center bg-background p-6">{body}</div> : body
}
