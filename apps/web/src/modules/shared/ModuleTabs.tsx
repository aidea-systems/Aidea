import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router'

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/design/ui/tabs'

export interface ModuleTab {
  id: string
  label: string
  /** A count beside the label: open items, alerts. */
  count?: number
  content: ReactNode
}

/**
 * The tabs of a module screen. The open tab lives in the address (`?tab=`), so
 * a link from a notification, a report or the assistant can open the right one
 * and the back button works. Only the open tab is rendered.
 */
export function ModuleTabs({ label, tabs }: { label: string; tabs: ModuleTab[] }) {
  const [params, setParams] = useSearchParams()
  const requested = params.get('tab')
  const current = tabs.find((tab) => tab.id === requested)?.id ?? tabs[0]?.id

  const select = (id: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        if (id === tabs[0]?.id) next.delete('tab')
        else next.set('tab', id)
        // A record that was open belongs to the tab that is being left.
        next.delete('record')
        return next
      },
      { replace: true },
    )

  if (tabs.length === 0) return null
  if (tabs.length === 1) return <>{tabs[0].content}</>

  return (
    <Tabs value={current} onValueChange={select} className="gap-4">
      <TabsList aria-label={label} className="max-w-full justify-start overflow-x-auto">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id} className="flex-none gap-1.5 px-3">
            {tab.label}
            {tab.count ? <span className="rounded-md bg-surface px-1.5 text-xs text-muted-foreground">{tab.count}</span> : null}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id} className="space-y-4">
          {tab.id === current ? tab.content : null}
        </TabsContent>
      ))}
    </Tabs>
  )
}
