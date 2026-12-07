import { ExternalLink, SearchX } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/design/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/design/ui/tabs'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton, SkeletonText } from './Skeleton'
import type { AsyncStateProps } from './state'

export interface RecordDrawerTab {
  id: string
  label: string
  content: ReactNode
}

export interface RecordDrawerProps extends AsyncStateProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  subtitle?: string
  /** A StatusChip shown beside the title. */
  chip?: ReactNode
  /** Summary first (spec 4.4): the handful of facts someone needs at a glance. */
  summary?: ReactNode
  /** Detail tabs. */
  tabs?: RecordDrawerTab[]
  /** History is always the last tab. */
  history?: ReactNode
  /** The full page for this record, when one exists. */
  fullPageHref?: string
  /** Actions for this record, pinned to the bottom. */
  actions?: ReactNode
}

export function RecordDrawer({
  open,
  onOpenChange,
  title,
  subtitle,
  chip,
  summary,
  tabs = [],
  history,
  fullPageHref,
  actions,
  status = 'ready',
  empty,
  error,
}: RecordDrawerProps) {
  const allTabs = history ? [...tabs, { id: 'history', label: 'History', content: history }] : tabs

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-slot="record-drawer"
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[480px]"
      >
        <SheetHeader className="border-b border-border pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="text-lg font-semibold">{status === 'loading' ? 'Loading record' : title}</SheetTitle>
            {status === 'ready' ? chip : null}
          </div>
          <SheetDescription className={subtitle ? undefined : 'sr-only'}>
            {subtitle ?? 'Record details'}
          </SheetDescription>
          {fullPageHref && status === 'ready' ? (
            <Link
              to={fullPageHref}
              className="inline-flex w-fit items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              Open full page
              <ExternalLink className="size-3.5" aria-hidden />
            </Link>
          ) : null}
        </SheetHeader>

        <div className="flex-1 overflow-y-auto">
          {status === 'loading' ? (
            <LoadingRegion label="Loading record" className="space-y-6 p-4">
              <div className="grid grid-cols-2 gap-4">
                {Array.from({ length: 4 }, (_, index) => (
                  <div key={index} className="space-y-1.5">
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="h-4 w-24" />
                  </div>
                ))}
              </div>
              <Skeleton className="h-8 w-56" />
              <SkeletonText lines={5} />
            </LoadingRegion>
          ) : status === 'error' ? (
            <ErrorState {...error} />
          ) : status === 'empty' ? (
            <EmptyState
              icon={SearchX}
              title="Record not found"
              description="It may have been removed, or the demo data was reset."
              {...empty}
            />
          ) : (
            <>
              {summary ? <div className="border-b border-border p-4">{summary}</div> : null}
              {allTabs.length > 0 ? (
                <Tabs defaultValue={allTabs[0].id} className="gap-0 p-4">
                  <TabsList className="max-w-full justify-start overflow-x-auto">
                    {allTabs.map((tab) => (
                      <TabsTrigger key={tab.id} value={tab.id} className="flex-none px-3">
                        {tab.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  {allTabs.map((tab) => (
                    <TabsContent key={tab.id} value={tab.id} className="pt-4">
                      {tab.content}
                    </TabsContent>
                  ))}
                </Tabs>
              ) : null}
            </>
          )}
        </div>

        {actions && status === 'ready' ? <SheetFooter className="border-t border-border">{actions}</SheetFooter> : null}
      </SheetContent>
    </Sheet>
  )
}

/** Label and value pairs for a drawer summary. */
export function SummaryFacts({ facts }: { facts: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
      {facts.map((fact) => (
        <div key={fact.label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{fact.label}</dt>
          <dd className="truncate text-base text-foreground">{fact.value}</dd>
        </div>
      ))}
    </dl>
  )
}
