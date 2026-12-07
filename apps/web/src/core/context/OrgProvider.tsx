import { useQuery } from '@tanstack/react-query'
import { createContext, useContext, type ReactNode } from 'react'

import { getOrganization } from '@/data/repositories'

import { indexOrganization, type OrgIndex } from './organization'

const OrgContext = createContext<OrgIndex | null>(null)

// eslint-disable-next-line react-refresh/only-export-components
export function useOrganizationQuery() {
  return useQuery({
    queryKey: ['organization'],
    queryFn: getOrganization,
    select: indexOrganization,
    staleTime: Infinity,
  })
}

export function OrgProvider({ org, children }: { org: OrgIndex; children: ReactNode }) {
  return <OrgContext.Provider value={org}>{children}</OrgContext.Provider>
}

/** The loaded organization. The shell renders its children only once it has arrived. */
// eslint-disable-next-line react-refresh/only-export-components
export function useOrg(): OrgIndex {
  const org = useContext(OrgContext)
  if (!org) throw new Error('useOrg must be used inside the application shell')
  return org
}
