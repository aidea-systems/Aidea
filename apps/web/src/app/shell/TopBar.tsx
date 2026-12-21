import { Link } from 'react-router'

import { useAccess } from '@/core/access'
import { ContextSwitcher } from '@/core/context/ContextSwitcher'
import { NotificationsPanel } from '@/core/notifications/NotificationsPanel'
import { useNotifications } from '@/modules/shared/useNotifications'

import { UserMenu } from './UserMenu'

/**
 * The bell with its lines. The panel is the core's and knows no module, so
 * the shell, which may read the modules, gathers the lines for it.
 */
function Notifications() {
  const { entries, status, retry } = useNotifications()
  return <NotificationsPanel entries={entries} status={status} onRetry={retry} />
}

/**
 * Top bar, 56 px: context switcher, notifications and user menu (spec 5.1).
 *
 * Search and the assistant take their places here when they have a backend
 * (core/connected). There is no "Sample data" badge: nothing in this app is
 * sample data.
 */
export function TopBar() {
  const access = useAccess()
  return (
    <header
      data-slot="top-bar"
      className="flex h-14 shrink-0 items-center gap-1 border-b border-border bg-surface px-2 md:gap-2 md:px-4"
    >
      <Link to={access.home()} className="mr-2 text-lg font-semibold tracking-tight text-foreground max-md:hidden">
        AIDEA <span className="font-normal text-muted-foreground">HoReCa</span>
      </Link>
      <ContextSwitcher />
      {/* On a phone the controls keep their size and the context switcher gives way (its name truncates). */}
      <div className="flex items-center justify-end max-md:ml-auto max-md:flex-none md:min-w-0 md:flex-1 md:gap-2">
        <Notifications />
        <UserMenu />
      </div>
    </header>
  )
}
