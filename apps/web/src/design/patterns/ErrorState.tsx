import { RefreshCw, TriangleAlert } from 'lucide-react'

import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'

import type { ErrorContent } from './state'

export interface ErrorStateProps extends ErrorContent {
  size?: 'sm' | 'md'
  className?: string
}

export function ErrorState({
  title = 'This could not be loaded',
  message = 'Something went wrong while loading the sample data.',
  onRetry,
  size = 'md',
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      data-slot="error-state"
      className={cn(
        'flex flex-col items-center justify-center text-center',
        size === 'md' ? 'gap-3 px-6 py-12' : 'gap-2 px-4 py-6',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-center justify-center rounded-lg bg-bad-soft text-bad',
          size === 'md' ? 'size-10' : 'size-8',
        )}
      >
        <TriangleAlert className={size === 'md' ? 'size-5' : 'size-4'} aria-hidden />
      </div>
      <div className="max-w-sm space-y-1">
        <p className={cn('font-medium text-foreground', size === 'md' ? 'text-lg' : 'text-base')}>{title}</p>
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry ? (
        <Button variant="outline" onClick={onRetry} className="mt-1">
          <RefreshCw aria-hidden />
          Try again
        </Button>
      ) : null}
    </div>
  )
}
