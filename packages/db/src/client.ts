import { type PostgresJsDatabase, drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

/**
 * Two distinct DB connection modes per ADR 0010.
 *
 *  - `getUserModeDb`    — connects as `app_user` (no BYPASSRLS). Used for
 *    request handlers acting on behalf of an authenticated user. Tenant
 *    context is set via `set_config('app.current_tenant_id', ...)` at the
 *    start of each transaction (Part 2 lands the helper).
 *
 *  - `getServiceModeDb` — connects as `app_service` (BYPASSRLS). Used for
 *    system jobs, adapter ingestion, cross-tenant maintenance, and the
 *    auth middleware (which is necessarily cross-tenant). Every query
 *    issued through this client must filter by tenant_id explicitly —
 *    no exceptions.
 *
 * The two factories return the same `Database` type by design: repository
 * code shouldn't care which mode it got. Selecting the right mode is the
 * caller's responsibility (request flow vs. system flow). Roles are created
 * out-of-band via scripts/bootstrap-roles.sql.
 *
 * Both factories use `prepare: false` because Supavisor runs in transaction
 * mode by default; prepared statements don't survive between transactions
 * across pooled connections. Locally (direct connection) it's harmless.
 */

export type Database = PostgresJsDatabase;

export interface DbClientOptions {
  databaseUrl: string;
  maxConnections?: number;
}

function createDb(opts: DbClientOptions): Database {
  const client = postgres(opts.databaseUrl, {
    max: opts.maxConnections ?? 10,
    prepare: false,
  });
  return drizzle(client);
}

export function getUserModeDb(opts: DbClientOptions): Database {
  return createDb(opts);
}

export function getServiceModeDb(opts: DbClientOptions): Database {
  return createDb(opts);
}
