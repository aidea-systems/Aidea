import { Inbox } from 'lucide-react'

import { cn } from '@/design/lib/utils'

import type { EmptyContent } from './state'

export interface EmptyStateProps extends EmptyContent {
  /** "sm" fits inside cards and panels; "md" fills a page area. */
  size?: 'sm' | 'md'
  className?: string
}

export function EmptyState({
  title = 'Nothing here yet',
  description,
  action,
  icon: Icon = Inbox,
  size = 'md',
  className,
}: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        'flex flex-col items-center justify-center text-center',
        size === 'md' ? 'gap-3 px-6 py-12' : 'gap-2 px-4 py-6',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-center justify-center rounded-lg bg-surface-muted text-muted-foreground',
          size === 'md' ? 'size-10' : 'size-8',
        )}
      >
        <Icon className={size === 'md' ? 'size-5' : 'size-4'} aria-hidden />
      </div>
      <div className="max-w-sm space-y-1">
        <p className={cn('font-medium text-foreground', size === 'md' ? 'text-lg' : 'text-base')}>{title}</p>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="pt-1">{action}</div> : null}
    </div>
  )
}
