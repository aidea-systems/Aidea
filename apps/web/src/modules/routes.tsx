import type { RouteObject } from 'react-router'

import type { ModuleConfig } from '@/core/packs'

/**
 * The routes of the shared modules for one application, under /unit/:unitId.
 * A module is mounted when the pack configures it, and it receives that
 * configuration and nothing else: the paths are the same in every industry
 * (spec 5.4).
 *
 * No shared module has moved into this app yet. Each is added here when the
 * backend for it exists, in the change that also lists it in core/connected.
 */
export function moduleRoutes(_config: ModuleConfig): RouteObject[] {
  return []
}
