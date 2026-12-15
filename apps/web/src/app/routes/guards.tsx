import type { ReactNode } from 'react'
import { Navigate, useParams } from 'react-router'

import { Company } from '@/apps/group'
import { useAccess, type AdminScreen, type GroupScreen } from '@/core/access'
import { useOrg } from '@/core/context'

import { NoAccess } from '../pages/NoAccess'
import { NotFound } from '../pages/NotFound'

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

export function RequireGroup({ screen, children }: { screen: Exclude<GroupScreen, 'company'>; children: ReactNode }) {
  const access = useAccess()
  return access.canOpenGroup(screen) ? children : <NoAccess />
}

// CompanyRoute of the original returns with the company page.

/** A company's page: not found for an id that is no company, and no access for one the user may not open. */
export function CompanyRoute() {
  const { companyId = '' } = useParams()
  const org = useOrg()
  const access = useAccess()
  const company = org.byId.get(companyId)
  if (company?.kind !== 'company') return <NotFound />
  if (!access.canOpenGroup('company', company.id)) return <NoAccess />
  return <Company companyId={company.id} />
}
