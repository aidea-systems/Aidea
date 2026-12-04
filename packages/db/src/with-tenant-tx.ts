import { getCurrentTenantContext } from '@bi/core';
import { sql } from 'drizzle-orm';
import type { Database } from './client.js';

/**
 * Helpers that wrap a Drizzle transaction with the dual-GUC tenant context
 * required by ADR 0010. Every transaction touching tenant-scoped or
 * actor-aware data sets BOTH `app.current_tenant_id` and `app.current_user_id`
 * via `set_config(name, value, true)`. The `true` makes the GUC
 * transaction-scoped — required because connections are pooled and a
 * session-level value would leak between requests.
 *
 * Direct `set_config` calls outside these helpers are forbidden by ADR 0010;
 * these are the only sanctioned mechanism. Whether RLS is enforced is a
 * property of the underlying connection (user-mode vs service-mode), not of
 * these helpers.
 */

// The Drizzle transaction callback's parameter type is awkward to name
// directly. Derive it from the `Database['transaction']` signature so it
// stays in sync if drizzle-orm reshapes its types.
export type TenantTx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Opens a transaction, sets the dual GUCs from the active TenantContext, and
 * runs `fn(tx)`. The TenantContext is read from AsyncLocalStorage via
 * `getCurrentTenantContext()`; absence is a programming error and surfaces as
 * `MissingTenantContextError`.
 *
 * Used by request handlers running on behalf of authenticated users.
 */
export async function withTenantTx<T>(db: Database, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
  const ctx = getCurrentTenantContext();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.current_tenant_id', ${ctx.tenantId}, true)`);
    await tx.execute(sql`select set_config('app.current_user_id', ${ctx.userId}, true)`);
    return fn(tx);
  });
}

/**
 * Service-mode counterpart that takes `tenantId` and `actorId` as explicit
 * parameters because there is no AsyncLocalStorage frame in adapters or jobs.
 *
 * For system-originated work with no human actor, pass `SYSTEM_ACTOR_ID`
 * (from `@bi/core`) as `actorId`.
 */
export async function withExplicitTenant<T>(
  db: Database,
  tenantId: string,
  actorId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.current_tenant_id', ${tenantId}, true)`);
    await tx.execute(sql`select set_config('app.current_user_id', ${actorId}, true)`);
    return fn(tx);
  });
}
