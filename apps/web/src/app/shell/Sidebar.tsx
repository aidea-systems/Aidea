import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'

import { MEDIA, useMediaQuery } from '@/design/lib/use-media-query'
import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'

import { NavList } from './NavList'
import { useShellStore } from './shell-store'
import { useShellNavigation } from './useShellNavigation'

/**
 * Left sidebar: 240 px, collapsible to 64 px. Collapsed by default on tablet.
 * Not rendered on phone, where BottomTabBar takes over (spec 4.3).
 */
export function Sidebar() {
  const { sections, admin } = useShellNavigation()
  const isDesktop = useMediaQuery(MEDIA.desktop)
  const preference = useShellStore((state) => state.sidebarCollapsed)
  const setCollapsed = useShellStore((state) => state.setSidebarCollapsed)
  const collapsed = preference ?? !isDesktop

  return (
    <aside
      data-slot="sidebar"
      data-collapsed={collapsed}
      className={cn(
        'flex shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-150 max-md:hidden',
        collapsed ? 'w-16' : 'w-60',
      )}
    >
      <nav aria-label="Main" className={cn('flex-1 overflow-y-auto', collapsed ? 'px-3 py-3' : 'p-3')}>
        <NavList sections={sections} collapsed={collapsed} />
      </nav>
      {admin ? (
        <nav aria-label="Administration" className={cn('border-t border-border', collapsed ? 'px-3 py-3' : 'p-3')}>
          <NavList sections={[admin]} collapsed={collapsed} />
        </nav>
      ) : null}
      <div className={cn('flex border-t border-border p-2', collapsed ? 'justify-center' : 'justify-end')}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
          className="text-muted-foreground"
        >
          {collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
        </Button>
      </div>
    </aside>
  )
}
