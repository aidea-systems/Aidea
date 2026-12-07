import type { ReactNode } from 'react'
import { Navigate } from 'react-router'

import { useAccess, type AdminScreen } from '@/core/access'

import { NoAccess } from '../pages/NoAccess'

/** "/" sends each user to where they land (spec 6). */
export function RootRedirect() {
  const access = useAccess()
  return <Navigate to={access.home()} replace />
}

export function RequireAdmin({ screen, children }: { screen: AdminScreen; children: ReactNode }) {
  const access = useAccess()
  return access.canOpenAdmin(screen) ? children : <NoAccess />
}

const ADMIN_SCREENS: AdminScreen[] = ['organization', 'users', 'modules', 'integrations']

/** /admin opens the first administration screen the user may see. */
export function AdminIndex() {
  const access = useAccess()
  const first = ADMIN_SCREENS.find((screen) => access.canOpenAdmin(screen))
  return first ? <Navigate to={`/admin/${first}`} replace /> : <NoAccess />
}

// RequireGroup and CompanyRoute of the original return with the group layer.
