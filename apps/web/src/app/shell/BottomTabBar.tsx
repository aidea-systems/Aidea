import { Ellipsis } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { cn } from '@/design/lib/utils'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/design/ui/sheet'

import { NavList } from './NavList'
import { useShellNavigation, type ShellNavItem } from './useShellNavigation'

const MAX_TABS = 4
/* Tabs share the width by label length, so a long label ("Today's service") is not cut while "More" has room to spare. */
const tabClass = 'flex min-h-14 min-w-11 flex-auto flex-col items-center justify-center gap-0.5 px-1 text-xs font-medium'

/**
 * Phone navigation: a bottom tab bar with at most four items for the role
 * (spec 4.3). When the persona has more than four destinations, the fourth tab
 * is "More" and opens the full grouped list.
 */
export function BottomTabBar() {
  const { sections, admin } = useShellNavigation()
  const [moreOpen, setMoreOpen] = useState(false)

  const everything = admin ? [...sections, admin] : sections
  const own: ShellNavItem[] = sections.filter((section) => section.id !== 'outlets' && section.id !== 'parent').flatMap((section) => section.items)
  const total = everything.reduce((count, section) => count + section.items.length, 0)
  const needsMore = total > MAX_TABS
  const tabs = own.slice(0, needsMore ? MAX_TABS - 1 : MAX_TABS)
  const activeInMore = needsMore && !tabs.some((tab) => tab.active)

  if (total === 0) return null

  return (
    <nav
      aria-label="Main"
      data-slot="bottom-tab-bar"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          to={tab.href}
          aria-current={tab.active ? 'page' : undefined}
          className={cn(tabClass, 'rounded-none', tab.active ? 'text-primary' : 'text-muted-foreground')}
        >
          <tab.icon className="size-5" aria-hidden />
          <span className="max-w-full truncate">{tab.label}</span>
        </Link>
      ))}
      {needsMore ? (
        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetTrigger asChild>
            <button type="button" className={cn(tabClass, activeInMore ? 'text-primary' : 'text-muted-foreground')}>
              <Ellipsis className="size-5" aria-hidden />
              <span>More</span>
            </button>
          </SheetTrigger>
          <SheetContent side="bottom" className="max-h-[85dvh] gap-0 rounded-t-lg">
            <SheetHeader className="border-b border-border">
              <SheetTitle className="text-lg font-semibold">Navigation</SheetTitle>
              <SheetDescription className="sr-only">Every area you can open in this context.</SheetDescription>
            </SheetHeader>
            <div className="overflow-y-auto p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
              <NavList sections={everything} touch onNavigate={() => setMoreOpen(false)} />
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
    </nav>
  )
}
