import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

/**
 * Two connection modes exist for a reason:
 *
 * - `user`: a regular Postgres connection that honors RLS policies.
 *   Use for any query made on behalf of an end user. The tenant context
 *   (set via `set_config('app.current_tenant_id', ...)`) determines what
 *   rows are visible. This is how day-to-day application queries run.
 *
 * - `service`: a service-role connection that bypasses RLS.
 *   Use for system operations: migrations, cross-tenant jobs, adapter
 *   ingestion that resolves tenant from payload, admin tooling. With great
 *   power comes great responsibility — any query on this client that
 *   forgets to filter by tenant_id is a data leak.
 *
 * The distinction is load-bearing. Never paper over it with a "just use
 * service role, it's simpler" shortcut — that's how multi-tenant systems
 * leak data between customers.
 */

export type DbMode = 'user' | 'service';

export interface DbClientConfig {
  databaseUrl: string;
  mode: DbMode;
  maxConnections?: number;
}

export function createDbClient(config: DbClientConfig) {
  const client = postgres(config.databaseUrl, {
    max: config.maxConnections ?? 10,
    // Transaction-scoped session variables require sessions, not transactions,
    // from the pooler. If you use Supavisor in transaction mode, tenant context
    // must be re-set per transaction.
    prepare: false,
  });

  return {
    client,
    db: drizzle(client),
    mode: config.mode,
  };
}

export type Database = ReturnType<typeof createDbClient>['db'];
