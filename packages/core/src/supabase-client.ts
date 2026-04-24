import { type SupabaseClient, createClient } from '@supabase/supabase-js';

/**
 * Two distinct Supabase clients for two distinct purposes:
 *
 * - `anonClient`: uses the anon (public) key. Respects RLS. Represents
 *   an unauthenticated user by default. Pass a user's JWT to make it
 *   act as that user.
 *
 * - `serviceClient`: uses the service_role key. Bypasses RLS entirely.
 *   Server-side only. Never expose to any client-side code, never commit
 *   the service role key, never return it in an API response.
 *
 * The separation mirrors the DB client's user/service modes. Same safety
 * story: bypassing RLS is necessary for some operations (system jobs,
 * adapter ingestion) but any bypass query that forgets to scope by
 * tenant_id is a data leak.
 */

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

let config: SupabaseConfig | null = null;
let anonClient: SupabaseClient | null = null;
let serviceClient: SupabaseClient | null = null;

export function initSupabase(cfg: SupabaseConfig): void {
  config = cfg;

  anonClient = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  serviceClient = createClient(cfg.url, cfg.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export function getAnonClient(): SupabaseClient {
  if (!anonClient) {
    throw new Error('Supabase anon client not initialized. Call initSupabase() at startup.');
  }
  return anonClient;
}

export function getServiceClient(): SupabaseClient {
  if (!serviceClient) {
    throw new Error('Supabase service client not initialized. Call initSupabase() at startup.');
  }
  return serviceClient;
}

/**
 * Create an ephemeral Supabase client scoped to a specific user's JWT.
 * Use this when acting on behalf of an authenticated user via PostgREST.
 * For direct Postgres queries via Drizzle, use the DB client with the
 * tenant context instead.
 */
export function createUserScopedClient(jwt: string): SupabaseClient {
  if (!config) {
    throw new Error('Supabase not initialized. Call initSupabase() at startup.');
  }
  return createClient(config.url, config.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${jwt}`,
      },
    },
  });
}
