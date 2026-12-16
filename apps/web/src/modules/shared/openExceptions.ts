import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { useAccess } from '@/core/access'
import type { AsyncStatus } from '@/design/patterns'
import { listExceptions } from '@/data/repositories'

import { resolveException, type OpenException } from './exceptions'

export interface OpenExceptions {
  status: AsyncStatus
  /** What this user may see, most severe first. */
  entries: OpenException[]
  retry: () => void
}

/**
 * The exceptions feed, resolved to sentences and links. Pass `enabled: false`
 * for a user who may not read it, so nothing is asked on their behalf.
 */
export function useOpenExceptions(enabled = true): OpenExceptions {
  const access = useAccess()
  const query = useQuery({ queryKey: ['exceptions'], queryFn: listExceptions, enabled })
  const entries = useMemo(() => (query.data ?? []).flatMap((entry) => resolveException(entry, access) ?? []), [query.data, access])
  return {
    status: !enabled ? 'empty' : query.isPending ? 'loading' : query.isError ? 'error' : 'ready',
    entries,
    retry: () => void query.refetch(),
  }
}
