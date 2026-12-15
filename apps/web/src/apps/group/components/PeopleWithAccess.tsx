import { useQuery } from '@tanstack/react-query'

import { grantReach, roleLabel } from '@/core/access'
import { useOrg } from '@/core/context'
import { DataTable, type DataTableColumn } from '@/design/patterns'
import { listUsers } from '@/data/repositories'

interface AccessRow {
  id: string
  name: string
  /** The address they were added with, when there is one. */
  email?: string
  role: string
  place: string
  reach: string
}

const COLUMNS: DataTableColumn<AccessRow>[] = [
  {
    id: 'name',
    header: 'Person',
    sortValue: (row) => row.name,
    cell: (row) => (
      <span className="block min-w-0">
        <span className="block truncate font-medium text-foreground">{row.name}</span>
        {row.email && row.email !== row.name ? <span className="block truncate text-xs text-muted-foreground">{row.email}</span> : null}
      </span>
    ),
  },
  { id: 'role', header: 'Role', sortValue: (row) => row.role, cell: (row) => row.role },
  { id: 'place', header: 'At', sortValue: (row) => row.place, cell: (row) => row.place },
  { id: 'reach', header: 'Reaches', hideOnPhone: true, cell: (row) => <span className="text-muted-foreground">{row.reach}</span> },
]

/**
 * People with access to a company (spec 8.2): every grant that reaches it, as
 * "role at place". A grant at the group reaches every company; a grant at one
 * of the company's units reaches that unit. Read from the users the server
 * lists; the original's persona line and "external" mark have nothing here.
 */
export function PeopleWithAccess({ companyId }: { companyId: string }) {
  const org = useOrg()
  const users = useQuery({ queryKey: ['users'], queryFn: listUsers })

  /** Is this node the company, above it, or inside it? */
  const reaches = (nodeId: string): boolean => {
    if (nodeId === org.root.id) return true
    let node = org.byId.get(nodeId)
    while (node) {
      if (node.id === companyId) return true
      node = node.parentId ? org.byId.get(node.parentId) : undefined
    }
    return false
  }

  const rows: AccessRow[] = (users.data?.users ?? []).flatMap((user) =>
    user.grants.flatMap((grant) => {
      const place = org.byId.get(grant.at)
      if (!place || !reaches(place.id)) return []
      return [
        {
          id: grant.id,
          name: user.name,
          ...(user.email ? { email: user.email } : {}),
          role: roleLabel(grant.roleId),
          place: place.name,
          reach: grantReach(grant, place.kind),
        },
      ]
    }),
  )

  return (
    <DataTable
      label="People with access"
      rows={rows}
      columns={COLUMNS}
      getRowId={(row) => row.id}
      status={users.isPending ? 'loading' : users.isError ? 'error' : undefined}
      error={{ title: 'The people with access could not be loaded', message: 'Nothing was lost. Try again.', onRetry: () => void users.refetch() }}
      empty={{ title: 'Nobody has access yet', description: 'People appear here once they are granted a role at this company or one of its units.' }}
    />
  )
}
