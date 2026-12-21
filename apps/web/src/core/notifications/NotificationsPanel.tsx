import { Bell } from 'lucide-react'
import { useId, useState } from 'react'

import { demoNow, formatAge } from '@/core/format'
import { ExceptionList, type ExceptionItem } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/design/ui/popover'
import { Switch } from '@/design/ui/switch'

import type { NotificationEntry } from './news'
import { chime, isSoundOn, setSoundOn } from './sound'
import { useAnnouncements } from './useAnnouncements'

export interface NotificationsPanelProps {
  /** What the reader has to know about, the first line first. Whoever mounts the bell gathers them: this layer knows no module. */
  entries: NotificationEntry[]
  status: 'loading' | 'error' | 'ready'
  onRetry: () => void
}

/**
 * The bell (spec 5.5). The original's was fed by planted stories; this one
 * is given its lines, each worked out from what the server holds, and tells
 * the reader when one arrives: the count on the bell and in the tab's
 * title, a sound and a small notice (`./useAnnouncements`). The sound has a
 * switch that the device remembers.
 */
export function NotificationsPanel({ entries, status, onRetry }: NotificationsPanelProps) {
  const [open, setOpen] = useState(false)
  const [sound, setSound] = useState(isSoundOn)
  const soundId = useId()
  const opened = useAnnouncements(entries, status === 'ready')

  const now = demoNow()
  const items: ExceptionItem[] = entries.map((entry) => ({
    id: entry.id,
    severity: entry.severity,
    sentence: entry.sentence,
    location: entry.location,
    age: formatAge(entry.at, now),
    href: entry.href,
    onOpen: () => setOpen(false),
  }))
  const count = status === 'ready' ? items.length : 0

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) opened()
  }
  const onSound = (next: boolean) => {
    setSoundOn(next)
    setSound(next)
    if (next) chime('new')
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-lg"
          data-slot="notifications-trigger"
          aria-label={count > 0 ? `Notifications, ${count} open` : 'Notifications'}
          className="relative max-md:size-11"
        >
          <Bell aria-hidden />
          {count > 0 ? (
            <span
              aria-hidden
              className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground max-md:top-2 max-md:right-2"
            >
              {count}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 max-w-[calc(100vw-1rem)] gap-0 p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
          <h2 className="text-base font-semibold text-foreground">Notifications</h2>
          <div data-slot="notifications-sound" className="flex items-center gap-2">
            <label htmlFor={soundId} className="text-xs text-muted-foreground">
              Sound
            </label>
            <Switch id={soundId} checked={sound} onCheckedChange={onSound} />
          </div>
        </div>
        <div className="max-h-[min(60vh,28rem)] overflow-y-auto">
          <ExceptionList
            label="Notifications"
            items={items}
            status={status === 'ready' ? undefined : status}
            error={{ onRetry }}
            empty={{ title: 'You are all caught up', description: 'Nothing needs your attention right now.' }}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
