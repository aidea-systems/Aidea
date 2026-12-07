import { Link } from 'react-router'

import { cn } from '@/design/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/design/ui/tooltip'

import type { ShellNavSection } from './useShellNavigation'

interface NavListProps {
  sections: ShellNavSection[]
  /** Icons only, 64 px wide (spec 4.3). Labels move into tooltips and stay readable to screen readers. */
  collapsed?: boolean
  /** Larger rows for touch. */
  touch?: boolean
  onNavigate?: () => void
}

/** The grouped navigation list. Used by the sidebar and by the phone "More" sheet. */
export function NavList({ sections, collapsed = false, touch = false, onNavigate }: NavListProps) {
  return (
    <div className={cn('flex flex-col', collapsed ? 'gap-2' : 'gap-4')}>
      {sections.map((section, index) => (
        <section key={section.id} aria-label={section.label} data-nav-section={section.id}>
          {collapsed ? (
            index > 0 ? <div aria-hidden className="mx-2 mb-2 h-px bg-border" /> : null
          ) : (
            <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{section.label}</h2>
          )}
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const link = (
                <Link
                  to={item.href}
                  onClick={onNavigate}
                  aria-current={item.active ? 'page' : undefined}
                  aria-label={collapsed ? item.label : undefined}
                  data-accent={item.accent}
                  className={cn(
                    'flex items-center gap-2 rounded-md text-sm font-medium transition-colors',
                    touch ? 'min-h-11 px-3' : 'h-8 px-2',
                    collapsed && 'size-10 justify-center px-0',
                    item.active
                      ? 'bg-surface-muted text-primary'
                      : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
                  )}
                >
                  <item.icon className={cn('size-4 shrink-0', item.accent && 'text-primary')} aria-hidden />
                  {collapsed ? null : <span className="truncate">{item.label}</span>}
                </Link>
              )
              return (
                <li key={item.id} className={cn(collapsed && 'flex justify-center')}>
                  {collapsed ? (
                    <Tooltip>
                      <TooltipTrigger asChild>{link}</TooltipTrigger>
                      <TooltipContent side="right" sideOffset={6}>
                        {item.label}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    link
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
