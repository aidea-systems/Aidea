import { Ellipsis, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/design/ui/dropdown-menu'
import { Skeleton } from '@/design/ui/skeleton'

export interface PageHeaderMenuItem {
  label: string
  onSelect: () => void
  icon?: LucideIcon
  destructive?: boolean
}

export interface PageHeaderProps {
  title: string
  /** One line of context, for example "Hotel Navela · Today". */
  context?: string
  /** One primary action per view (spec 4). Pass a single Button. */
  primaryAction?: ReactNode
  /** Everything else goes in the overflow menu. */
  menu?: PageHeaderMenuItem[]
  /** Chips or other small status shown beside the context line. */
  meta?: ReactNode
  loading?: boolean
  className?: string
}

export function PageHeader({ title, context, primaryAction, menu, meta, loading, className }: PageHeaderProps) {
  if (loading) {
    return (
      <header data-slot="page-header" aria-busy="true" className={cn('flex items-start justify-between gap-4', className)}>
        <div className="space-y-2">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-64" />
        </div>
        <Skeleton className="h-8 w-28" />
      </header>
    )
  }

  return (
    <header
      data-slot="page-header"
      className={cn('flex flex-wrap items-start justify-between gap-x-4 gap-y-3', className)}
    >
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
        {context || meta ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {context ? <p className="text-sm text-muted-foreground">{context}</p> : null}
            {meta}
          </div>
        ) : null}
      </div>
      {primaryAction || menu?.length ? (
        <div className="flex shrink-0 items-center gap-2">
          {primaryAction}
          {menu?.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label="More actions">
                  <Ellipsis aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-48">
                {menu.map((item) => (
                  <DropdownMenuItem
                    key={item.label}
                    variant={item.destructive ? 'destructive' : 'default'}
                    onSelect={item.onSelect}
                  >
                    {item.icon ? <item.icon aria-hidden /> : null}
                    {item.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      ) : null}
    </header>
  )
}
