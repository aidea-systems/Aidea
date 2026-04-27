import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Request-scoped tenant context.
 *
 * AsyncLocalStorage propagates context through async boundaries without
 * having to pass it explicitly through every function call. Set once in
 * the HTTP middleware; read anywhere downstream.
 *
 * Every database query that might touch tenant data must either:
 *  (a) read the current tenant from this context and apply it as a filter, or
 *  (b) be explicitly marked as cross-tenant (system jobs, admin tools)
 *
 * For RLS-enforced queries via the user-mode DB client, the tenant is
 * set on the Postgres session via `set_config('app.current_tenant_id', ...)`
 * at the start of each transaction. RLS policies read from there.
 * This TypeScript-side context is what tells the middleware what value to set.
 */

export interface TenantContext {
  tenantId: string;
  userId: string;
  legalEntityId?: string;
  roles: string[];
  /**
   * JWT of the user making the request. Used when calling Supabase PostgREST
   * on behalf of the user (rare - most queries go through Drizzle).
   */
  jwt?: string;
}

const storage = new AsyncLocalStorage<TenantContext>();

export function runWithTenantContext<T>(context: TenantContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function getCurrentTenantContext(): TenantContext {
  const ctx = storage.getStore();
  if (!ctx) {
    throw new Error(
      'No tenant context set. This code path must run inside runWithTenantContext(). ' +
        'System jobs that run cross-tenant should use explicit tenant IDs, not this getter.',
    );
  }
  return ctx;
}

export function tryGetCurrentTenantContext(): TenantContext | undefined {
  return storage.getStore();
}
